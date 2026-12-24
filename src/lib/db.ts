// ============================================================
// MySQL Database Layer (mysql2)
// ============================================================
import webpush from 'web-push';
import { SESSION_DURATION_MS, sessionExpiry } from '@/lib/sessionLength';
import mysql, { type Pool, type RowDataPacket, type ResultSetHeader, type ExecuteValues, type QueryValues } from 'mysql2/promise';
import crypto from 'crypto';
import type {
  SchoolClass,
  Homework,
  Exam,
  Task,
  ScheduleDisruption,
  PeriodOverride,
  AppSettings,
  GradeHistoryEntry,
  SyncLogEntry,
} from '@/types';
import { v4 as uuid } from 'uuid';
import { parseStages } from '@/lib/stages';
import { detectApFromName, resolveIsApOnSync } from '@/lib/apDetection';
import { schoolYearOf } from '@/lib/schoolYear';
import { assertSafeTestDatabaseUrl } from '@/lib/testGuard';
import { dataMode, seal, unseal, looksEncrypted, usernameToken } from '@/lib/dataCrypto';
import { ENCRYPTED_COLUMNS, assertNotEncrypted, encryptDatabase, decryptDatabase, countEncryption } from '@/lib/dataMigration';

// A single connection pool reused across requests/invocations.
let _pool: Pool | null = null;
function getDb(): Pool {
  if (!_pool) {
    // Opt-in: set DATABASE_SSL=true to require an encrypted, certificate-
    // verified connection to MySQL. Off by default so deployments whose
    // provider doesn't offer TLS keep working; turn it on for any hosted DB.
    // Strip Postgres-only URL params (sslmode, channel_binding) that mysql2
    // doesn't understand; honour sslmode=require/verify-* as a TLS request.
    // GoDaddy's Secrets panel provides DB_HOST/DB_PORT/DB_NAME/DB_USER/
    // DB_PASSWORD; use those when DATABASE_URL isn't set.
    const e = process.env;
    const raw = e.DATABASE_URL ||
      (e.DB_HOST && e.DB_NAME && e.DB_USER
        ? `mysql://${encodeURIComponent(e.DB_USER)}:${encodeURIComponent(e.DB_PASSWORD ?? '')}@${e.DB_HOST}:${e.DB_PORT || 3306}/${e.DB_NAME}`
        : '');
    // Defence in depth: an automated test run (CANOPY_E2E=1) may only ever
    // talk to a local canopy_test* database, whatever the environment says.
    if (process.env.CANOPY_E2E === '1') assertSafeTestDatabaseUrl(raw);
    const url = new URL(raw);
    const sslMode = url.searchParams.get('sslmode');
    url.searchParams.delete('sslmode');
    url.searchParams.delete('channel_binding');
    const wantSsl = process.env.DATABASE_SSL === 'true' ||
      (sslMode !== null && sslMode !== 'disable');
    _pool = wantSsl
      ? mysql.createPool({ uri: url.toString(), connectTimeout: 4000, ssl: { rejectUnauthorized: true } })
      : mysql.createPool({ uri: url.toString(), connectTimeout: 4000 });
  }
  return _pool;
}

const DB_DOWN_CODES = new Set([
  'ETIMEDOUT', 'ECONNREFUSED', 'ECONNRESET', 'EHOSTUNREACH', 'ENETUNREACH',
  'ENOTFOUND', 'EAI_AGAIN', 'EPIPE', 'PROTOCOL_CONNECTION_LOST', 'PROTOCOL_SEQUENCE_TIMEOUT',
  // A missing or wrong data key: show the outage page rather than signing people out.
  'CANOPY_DATA_KEY',
]);

/** True when an error means the database server can't be reached (an outage),
 *  as opposed to a bug or bad query. Used to show the outage page. */
export function isDbUnavailable(e: unknown): boolean {
  const err = e as { code?: string; cause?: unknown; errors?: unknown[] } | null;
  if (!err || typeof err !== 'object') return false;
  if (typeof err.code === 'string' && DB_DOWN_CODES.has(err.code)) return true;
  if (Array.isArray(err.errors) && err.errors.some(isDbUnavailable)) return true;
  return err.cause ? isDbUnavailable(err.cause) : false;
}

/** Cheap reachability check, over the same pool (and TLS settings) as everything else. */
export async function pingDatabase(): Promise<void> {
  await getDb().query('SELECT 1');
}

async function rawQuery<T extends RowDataPacket>(
  sql: string,
  params: unknown[] = [],
): Promise<T[]> {
  const pool = getDb();
  const [rows] = await pool.query<T[]>(sql, params as QueryValues[]);
  return rows;
}

async function rawExecute(sql: string, params: unknown[] = []): Promise<void> {
  const pool = getDb();
  await pool.execute(sql, params as ExecuteValues[]);
}

// Settled once per process. With a key set, the schema is widened and existing
// rows are encrypted before anything else runs; without one, an already
// encrypted database is refused so plain text is never mixed back in.
let _ready: Promise<void> | null = null;
function ensureReady(): Promise<void> {
  if (!_ready) {
    const run = dataMode() === 'off' ? assertNotEncrypted(getDb()) : initializeDatabase();
    _ready = run.catch((e) => { _ready = null; throw e; });
  }
  return _ready;
}

// Convenience helper: run a query and return typed rows.
async function query<T extends RowDataPacket>(
  sql: string,
  params: unknown[] = [],
): Promise<T[]> {
  await ensureReady();
  return rawQuery<T>(sql, params);
}

// Convenience helper: run a write (INSERT / UPDATE / DELETE).
async function execute(sql: string, params: unknown[] = []): Promise<void> {
  await ensureReady();
  await rawExecute(sql, params);
}

/** Decrypt the student-data columns of a row. */
function openRow<T extends Record<string, unknown>>(table: string, row: T, userId: string): T {
  const out: Record<string, unknown> = { ...row };
  for (const column of ENCRYPTED_COLUMNS[table].columns) {
    if (column in out) out[column] = unseal(out[column], table, column, userId);
  }
  return out as T;
}

/** Sealer for one table and owner: s('name', value). */
const sealer = (table: string, userId: string) => (column: string, value: unknown) => seal(value, table, column, userId);

const compareText = (a: string, b: string) => a.localeCompare(b, 'en', { sensitivity: 'base' });

export type Write = { sql: string; params: unknown[] };

/** Run writes in one transaction: all of them land, or none do. */
export async function runWrites(writes: Write[]): Promise<void> {
  if (writes.length === 0) return;
  await ensureReady();
  const connection = await getDb().getConnection();
  try {
    await connection.beginTransaction();
    for (const w of writes) {
      await connection.execute(w.sql, w.params as ExecuteValues[]);
    }
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

/** True when a sync would write back exactly what is already stored. */
function unchanged<T extends object>(before: T, after: T, keys: (keyof T)[]): boolean {
  return keys.every((k) => JSON.stringify(before[k] ?? '') === JSON.stringify(after[k] ?? ''));
}

// Build a MySQL IN-clause placeholder string and matching params array.
// e.g. inClause(['a','b','c']) → { clause: 'IN (?,?,?)', params: ['a','b','c'] }
function inClause(ids: string[]): { clause: string; params: string[] } {
  return {
    clause: `IN (${ids.map(() => '?').join(',')})`,
    params: ids,
  };
}

// Check if a column already exists in a table via INFORMATION_SCHEMA.
async function columnExists(table: string, column: string): Promise<boolean> {
  const db = process.env.DATABASE_URL
    ? new URL(process.env.DATABASE_URL).pathname.replace(/^\//, '')
    : '';
  const rows = await rawQuery(
    `SELECT 1 FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?`,
    [table, column],
  );
  void db; // suppress unused-var lint — DATABASE() is used directly in SQL
  return rows.length > 0;
}

const VERSIONED_TABLES = ['classes', 'homework', 'exams', 'tasks', 'disruptions', 'settings', 'grade_history', 'sync_log', 'archived_classes', 'grade_sandbox'] as const;
export type VersionedTable = (typeof VERSIONED_TABLES)[number];

/** A string that changes whenever the user's rows in any of these tables do. */
export async function getDataVersion(userId: string, tables: readonly VersionedTable[]): Promise<string> {
  const rows = await query<RowDataPacket>(
    tables.map((t) => `SELECT '${t}' AS t, COUNT(*) AS n, CAST(MAX(row_version) AS CHAR) AS v FROM \`${t}\` WHERE user_id = ?`).join(' UNION ALL '),
    tables.map(() => userId),
  );
  return rows.map((r) => `${r.t}:${r.n}:${r.v}`).sort().join('|');
}

// Conditionally add a column; MySQL < 8.0 lacks IF NOT EXISTS on ALTER TABLE.
async function addColumnIfMissing(
  table: string,
  column: string,
  definition: string,
): Promise<void> {
  if (!(await columnExists(table, column))) {
    await rawExecute(`ALTER TABLE \`${table}\` ADD COLUMN \`${column}\` ${definition}`);
  }
}

// Check if an index already exists on a table via INFORMATION_SCHEMA.
async function indexExists(table: string, indexName: string): Promise<boolean> {
  const rows = await rawQuery(
    `SELECT 1 FROM information_schema.STATISTICS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND INDEX_NAME = ?`,
    [table, indexName],
  );
  return rows.length > 0;
}

// Conditionally create an index; standard MySQL (unlike MariaDB) has no
// IF NOT EXISTS clause on CREATE INDEX at all.
async function createIndexIfMissing(
  indexName: string,
  table: string,
  columnsExpr: string,
): Promise<void> {
  if (!(await indexExists(table, indexName))) {
    await rawExecute(`CREATE INDEX \`${indexName}\` ON \`${table}\` (${columnsExpr})`);
  }
}

// ---- Schema initialization ----

let _initializing: Promise<void> | null = null;

/** Create/upgrade the schema, then bring the stored data in line with the encryption setting. */
export function initializeDatabase(): Promise<void> {
  if (!_initializing) {
    _initializing = initializeOnce()
      .then(() => { _ready = Promise.resolve(); })
      .finally(() => { _initializing = null; });
  }
  return _initializing;
}

async function initializeOnce(): Promise<void> {
  const mode = dataMode();
  if (mode === 'off') {
    await ensureSchema();
    await assertNotEncrypted(getDb());
    return;
  }
  // One instance at a time: others wait here rather than write into columns that aren't widened yet.
  const lock = await getDb().getConnection();
  try {
    const [rows] = await lock.query<RowDataPacket[]>(`SELECT GET_LOCK(CONCAT(DATABASE(), ':canopy_init'), 120) AS got`);
    if (Number(rows[0]?.got) !== 1) throw new Error('Timed out waiting for database setup on another instance.');
    try {
      await ensureSchema();
      if (mode === 'on') await encryptDatabase(getDb());
      else await decryptDatabase(getDb());
    } finally {
      await lock.query(`SELECT RELEASE_LOCK(CONCAT(DATABASE(), ':canopy_init'))`);
    }
  } finally {
    lock.release();
  }
}

export async function getEncryptionStatus(): Promise<{ enabled: boolean; encrypted: number; plaintext: number }> {
  await ensureReady();
  if (dataMode() === 'off') return { enabled: false, encrypted: 0, plaintext: 0 };
  return { enabled: dataMode() === 'on', ...(await countEncryption(getDb())) };
}

/**
 * Skip the dozens of schema statements when this build has already applied
 * them. The marker is a hash of the schema code, so editing it re-runs it.
 */
async function ensureSchema(): Promise<void> {
  const source = `${createSchema}${backfillSyncLogTimezone}`;
  const marker = `schema_${crypto.createHash('sha256').update(source).digest('hex').slice(0, 32)}`;
  try {
    if ((await rawQuery(`SELECT 1 FROM schema_migrations WHERE name = ?`, [marker])).length > 0) return;
  } catch (e) {
    if ((e as { code?: string }).code !== 'ER_NO_SUCH_TABLE') throw e;
  }
  await createSchema(); // also creates schema_migrations
  await rawExecute(`INSERT IGNORE INTO schema_migrations (name) VALUES (?)`, [marker]);
}

async function createSchema(): Promise<void> {
  // Auth tables
  await rawExecute(`
    CREATE TABLE IF NOT EXISTS users (
      id VARCHAR(191) PRIMARY KEY,
      username VARCHAR(191) UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      created_at DATETIME DEFAULT NOW()
    )
  `);
  await rawExecute(`
    CREATE TABLE IF NOT EXISTS sessions (
      id VARCHAR(191) PRIMARY KEY,
      user_id VARCHAR(191) NOT NULL,
      expires_at DATETIME NOT NULL
    )
  `);

  // Personal API tokens (REST /api/v1 + MCP). Only a SHA-256 of the token is
  // stored — the raw value is shown to the user once at creation and can't be
  // recovered from the database. Timestamps are epoch-millis BIGINTs so expiry
  // checks never depend on the DB server's timezone.
  await rawExecute(`
    CREATE TABLE IF NOT EXISTS api_tokens (
      id VARCHAR(191) PRIMARY KEY,
      user_id VARCHAR(191) NOT NULL,
      name VARCHAR(100) NOT NULL,
      token_hash CHAR(64) NOT NULL UNIQUE,
      token_hint VARCHAR(8) NOT NULL,
      scope VARCHAR(16) NOT NULL,
      kind VARCHAR(8) NOT NULL DEFAULT 'api',
      created_at BIGINT NOT NULL,
      expires_at BIGINT NOT NULL,
      last_used_at BIGINT NULL,
      INDEX idx_api_tokens_user (user_id)
    )
  `);
  // 'api' tokens work only on /api/v1, 'mcp' tokens only on /api/mcp. Existing rows are API tokens.
  await addColumnIfMissing('api_tokens', 'kind', "VARCHAR(8) NOT NULL DEFAULT 'api'");

  // Data tables
  await rawExecute(`
    CREATE TABLE IF NOT EXISTS classes (
      id VARCHAR(191) PRIMARY KEY,
      user_id VARCHAR(191) NOT NULL DEFAULT '',
      name TEXT NOT NULL DEFAULT (''),
      teacher TEXT NOT NULL DEFAULT (''),
      room TEXT NOT NULL DEFAULT (''),
      color VARCHAR(50) NOT NULL DEFAULT '',
      period INTEGER NOT NULL DEFAULT 0,
      start_time VARCHAR(20) NOT NULL DEFAULT '',
      end_time VARCHAR(20) NOT NULL DEFAULT '',
      days JSON NOT NULL,
      day_times JSON,
      semester VARCHAR(50) NOT NULL DEFAULT '',
      source VARCHAR(50),
      source_id TEXT,
      grade VARCHAR(10),
      grade_percent DECIMAL(10,4),
      category_weights JSON,
      weight_source VARCHAR(50),
      is_ap TINYINT(1) NOT NULL DEFAULT 0
    )
  `);
  await rawExecute(`
    CREATE TABLE IF NOT EXISTS homework (
      id VARCHAR(191) PRIMARY KEY,
      user_id VARCHAR(191) NOT NULL DEFAULT '',
      class_id VARCHAR(191) NOT NULL DEFAULT '',
      title TEXT NOT NULL DEFAULT (''),
      description TEXT NOT NULL DEFAULT (''),
      due_date VARCHAR(20) NOT NULL DEFAULT '',
      completed TINYINT(1) NOT NULL DEFAULT 0,
      priority VARCHAR(20) NOT NULL DEFAULT 'medium',
      source VARCHAR(50) NOT NULL DEFAULT 'manual',
      source_id TEXT,
      score TEXT,
      category TEXT,
      flags TEXT,
      score_percent DECIMAL(10,4),
      stage_id VARCHAR(191),
      stages JSON,
      due_timing VARCHAR(50),
      teacher_note TEXT
    )
  `);
  await rawExecute(`
    CREATE TABLE IF NOT EXISTS exams (
      id VARCHAR(191) PRIMARY KEY,
      user_id VARCHAR(191) NOT NULL DEFAULT '',
      class_id VARCHAR(191) NOT NULL DEFAULT '',
      title TEXT NOT NULL DEFAULT (''),
      date VARCHAR(20) NOT NULL DEFAULT '',
      start_time VARCHAR(20) NOT NULL DEFAULT '',
      end_time VARCHAR(20) NOT NULL DEFAULT '',
      location TEXT NOT NULL DEFAULT (''),
      notes TEXT NOT NULL DEFAULT (''),
      weight_percent DECIMAL(10,4)
    )
  `);
  await rawExecute(`
    CREATE TABLE IF NOT EXISTS tasks (
      id VARCHAR(191) PRIMARY KEY,
      user_id VARCHAR(191) NOT NULL DEFAULT '',
      title TEXT NOT NULL DEFAULT (''),
      description TEXT NOT NULL DEFAULT (''),
      due_date VARCHAR(20) NOT NULL DEFAULT '',
      completed TINYINT(1) NOT NULL DEFAULT 0,
      priority VARCHAR(20) NOT NULL DEFAULT 'medium',
      category VARCHAR(100) NOT NULL DEFAULT 'General',
      class_id VARCHAR(191),
      stage_id VARCHAR(191),
      stages JSON,
      due_timing VARCHAR(50)
    )
  `);
  await rawExecute(`
    CREATE TABLE IF NOT EXISTS disruptions (
      id VARCHAR(191) PRIMARY KEY,
      user_id VARCHAR(191) NOT NULL DEFAULT '',
      date VARCHAR(20) NOT NULL DEFAULT '',
      end_date VARCHAR(20) NOT NULL DEFAULT '',
      type VARCHAR(50) NOT NULL DEFAULT '',
      label TEXT NOT NULL DEFAULT (''),
      period_overrides JSON NOT NULL,
      source_day_of_week INTEGER
    )
  `);

  // Settings — composite PK (user_id, key)
  await rawExecute(`
    CREATE TABLE IF NOT EXISTS settings (
      user_id VARCHAR(191) NOT NULL DEFAULT '',
      \`key\` VARCHAR(191) NOT NULL,
      value TEXT,
      PRIMARY KEY (user_id, \`key\`)
    )
  `);

  // Migration: add columns to existing tables (safe no-ops if already present)
  await addColumnIfMissing('classes', 'user_id', "VARCHAR(191) NOT NULL DEFAULT ''");
  await addColumnIfMissing('homework', 'user_id', "VARCHAR(191) NOT NULL DEFAULT ''");
  await addColumnIfMissing('exams', 'user_id', "VARCHAR(191) NOT NULL DEFAULT ''");
  await addColumnIfMissing('tasks', 'user_id', "VARCHAR(191) NOT NULL DEFAULT ''");
  await addColumnIfMissing('disruptions', 'user_id', "VARCHAR(191) NOT NULL DEFAULT ''");
  await addColumnIfMissing('disruptions', 'end_date', "VARCHAR(20) NOT NULL DEFAULT ''");
  await addColumnIfMissing('disruptions', 'source_day_of_week', 'INTEGER');

  // Indexes
  await createIndexIfMissing('idx_classes_user', 'classes', `user_id`);
  await createIndexIfMissing('idx_homework_user', 'homework', `user_id`);
  await createIndexIfMissing('idx_homework_user_source_class', 'homework', `user_id, source(20), class_id`);
  await createIndexIfMissing('idx_exams_user', 'exams', `user_id`);
  await createIndexIfMissing('idx_tasks_user', 'tasks', `user_id`);
  await createIndexIfMissing('idx_disruptions_user', 'disruptions', `user_id`);
  await createIndexIfMissing('idx_sessions_user', 'sessions', `user_id`);

  // Migration: category weights
  await addColumnIfMissing('classes', 'category_weights', 'JSON');
  await addColumnIfMissing('classes', 'weight_source', 'VARCHAR(50)');
  await addColumnIfMissing('exams', 'weight_percent', 'DECIMAL(10,4)');

  // grade_history
  await rawExecute(`
    CREATE TABLE IF NOT EXISTS grade_history (
      id VARCHAR(191) PRIMARY KEY,
      user_id VARCHAR(191) NOT NULL DEFAULT '',
      class_id VARCHAR(191) NOT NULL DEFAULT '',
      grade_percent DECIMAL(10,4),
      letter VARCHAR(10),
      semester VARCHAR(50) NOT NULL DEFAULT '',
      captured_at DATETIME DEFAULT NOW()
    )
  `);
  await createIndexIfMissing('idx_grade_history_class', 'grade_history', `user_id, class_id, captured_at`);

  // archived_classes — a snapshot of each PowerSchool class at the moment it
  // disappears from a sync (school-year rollover, dropped class), so past
  // years stay available for reference after the live class row is removed.
  // Purely additive: nothing the installed iOS app reads is changed.
  await rawExecute(`
    CREATE TABLE IF NOT EXISTS archived_classes (
      id VARCHAR(191) PRIMARY KEY,
      user_id VARCHAR(191) NOT NULL DEFAULT '',
      name TEXT NOT NULL,
      teacher TEXT NOT NULL,
      period INTEGER NOT NULL DEFAULT 0,
      grade VARCHAR(10),
      grade_percent DECIMAL(10,4),
      is_ap TINYINT(1) NOT NULL DEFAULT 0,
      school_year VARCHAR(20) NOT NULL DEFAULT '',
      archived_at DATETIME DEFAULT NOW()
    )
  `);
  await createIndexIfMissing('idx_archived_classes_user', 'archived_classes', `user_id`);

  // grade_sandbox — a student's pretend ("what if I'd scored…") grades for one
  // class: { "<assignment sourceId or id>": percent }. Never touches the real
  // homework rows or PowerSchool data; one row per (user, class).
  await rawExecute(`
    CREATE TABLE IF NOT EXISTS grade_sandbox (
      user_id VARCHAR(191) NOT NULL,
      class_id VARCHAR(191) NOT NULL,
      overrides JSON NOT NULL,
      updated_at BIGINT NOT NULL,
      PRIMARY KEY (user_id, class_id)
    )
  `);

  // sync_log
  await rawExecute(`
    CREATE TABLE IF NOT EXISTS sync_log (
      id VARCHAR(191) PRIMARY KEY,
      user_id VARCHAR(191) NOT NULL DEFAULT '',
      sync_id VARCHAR(191) NOT NULL DEFAULT '',
      occurred_at DATETIME DEFAULT NOW(),
      entity_type VARCHAR(50) NOT NULL DEFAULT '',
      entity_id VARCHAR(191) NOT NULL DEFAULT '',
      class_id VARCHAR(191),
      label TEXT NOT NULL DEFAULT (''),
      change_type VARCHAR(50) NOT NULL DEFAULT '',
      detail TEXT NOT NULL DEFAULT ('')
    )
  `);
  await createIndexIfMissing('idx_sync_log_user_time', 'sync_log', `user_id, occurred_at`);
  await createIndexIfMissing('idx_sync_log_class', 'sync_log', `user_id, class_id, occurred_at`);

  // powerschool_sync_status
  await rawExecute(`
    CREATE TABLE IF NOT EXISTS powerschool_sync_status (
      user_id VARCHAR(191) PRIMARY KEY,
      sync_id VARCHAR(191) NOT NULL DEFAULT '',
      status VARCHAR(20) NOT NULL DEFAULT 'idle',
      started_at DATETIME,
      finished_at DATETIME,
      log JSON,
      result JSON,
      error TEXT
    )
  `);

  // powerschool_sync_lock
  await rawExecute(`
    CREATE TABLE IF NOT EXISTS powerschool_sync_lock (
      user_id VARCHAR(191) PRIMARY KEY,
      sync_id VARCHAR(191) NOT NULL,
      acquired_at DATETIME DEFAULT NOW()
    )
  `);

  // Multi-school support (secondary to the single-school default — a user
  // with zero rows here is simply treated as having one, unlabeled school,
  // and nothing about their experience changes). Each row is an ADDITIONAL
  // PowerSchool login beyond the user's primary one (still stored via the
  // existing getPowerSchoolCredentials/setPowerSchoolCredentials settings
  // keys, untouched) — deliberately a separate table/sync path rather than
  // threading a school id through the primary syncClassesFromSource/
  // syncHomeworkFromSource merge logic, which is exactly the
  // delicate/battle-tested code the "make sure PowerSchool sync is right"
  // ask was about not risking a regression in.
  await rawExecute(`
    CREATE TABLE IF NOT EXISTS school_accounts (
      id VARCHAR(191) PRIMARY KEY,
      user_id VARCHAR(191) NOT NULL DEFAULT (''),
      school_name TEXT NOT NULL DEFAULT (''),
      url TEXT NOT NULL DEFAULT (''),
      username TEXT NOT NULL DEFAULT (''),
      password TEXT NOT NULL DEFAULT (''),
      created_at DATETIME DEFAULT NOW()
    )
  `);
  await createIndexIfMissing('idx_school_accounts_user', 'school_accounts', 'user_id');
  await addColumnIfMissing('school_accounts', 'last_status', 'VARCHAR(20)');
  await addColumnIfMissing('school_accounts', 'last_synced_at', 'BIGINT'); // epoch ms

  // Which school a class/task belongs to — NULL means "the user's one
  // (primary) school", matching every row that existed before this feature.
  // Only meaningful once a user has 1+ school_accounts rows; otherwise every
  // class is NULL and the UI never shows school grouping at all.
  await addColumnIfMissing('classes', 'school_name', 'TEXT');

  // With encryption on, `username` holds a lookup token and the name itself lives here.
  await addColumnIfMissing('users', 'username_enc', 'MEDIUMTEXT');

  // Admin support
  await addColumnIfMissing('users', 'role', "VARCHAR(20) NOT NULL DEFAULT 'user'");
  await addColumnIfMissing('sessions', 'created_at', 'DATETIME DEFAULT NOW()');

  // Stage pipeline columns
  await addColumnIfMissing('homework', 'stage_id', 'VARCHAR(191)');
  await addColumnIfMissing('homework', 'stages', 'JSON');
  await addColumnIfMissing('tasks', 'stage_id', 'VARCHAR(191)');
  await addColumnIfMissing('tasks', 'stages', 'JSON');

  // Due timing
  await addColumnIfMissing('homework', 'due_timing', 'VARCHAR(50)');
  await addColumnIfMissing('tasks', 'due_timing', 'VARCHAR(50)');

  // Teacher note
  await addColumnIfMissing('homework', 'teacher_note', 'TEXT');

  // AP flag
  await addColumnIfMissing('classes', 'is_ap', 'TINYINT(1) NOT NULL DEFAULT 0');

  // User-chosen display order on the Classes page (drag-to-reorder). NULL
  // until the user actually drags something, so existing/synced classes
  // keep sorting by period/name (see getClasses) with no migration needed.
  await addColumnIfMissing('classes', 'sort_order', 'INT');

  // Columns that can hold ciphertext start out as MEDIUMTEXT: the encryption
  // setup only re-checks column types every few hours.
  await addColumnIfMissing('classes', 'target_percent', 'MEDIUMTEXT');
  await addColumnIfMissing('classes', 'absences', 'MEDIUMTEXT');
  await addColumnIfMissing('classes', 'tardies', 'MEDIUMTEXT');
  await addColumnIfMissing('sessions', 'device', 'MEDIUMTEXT');
  await addColumnIfMissing('sessions', 'created_ms', 'BIGINT'); // epoch ms
  await addColumnIfMissing('sessions', 'last_seen_ms', 'BIGINT');

  // Browser push: one row per device, tied to the sign-in that turned it on.
  await rawExecute(`
    CREATE TABLE IF NOT EXISTS push_subscriptions (
      id VARCHAR(64) PRIMARY KEY,
      user_id VARCHAR(191) NOT NULL,
      session_id VARCHAR(191) NOT NULL,
      endpoint MEDIUMTEXT NOT NULL,
      p256dh MEDIUMTEXT NOT NULL,
      auth MEDIUMTEXT NOT NULL
    )
  `);
  // Alerts held until morning: one waiting row per user and kind.
  await rawExecute(`
    CREATE TABLE IF NOT EXISTS push_queue (
      user_id VARCHAR(191) NOT NULL,
      tag VARCHAR(20) NOT NULL,
      names MEDIUMTEXT NOT NULL,
      PRIMARY KEY (user_id, tag)
    )
  `);
  // Keys the server makes for itself.
  await rawExecute(`
    CREATE TABLE IF NOT EXISTS app_secrets (
      name VARCHAR(64) PRIMARY KEY,
      value TEXT NOT NULL
    )
  `);

  // When each row last changed, kept by the database itself so no write path
  // can forget it. Lists are only re-read when this (or the row count) moves.
  // (One query to see what's there: this runs on every cold start.)
  const versioned = await rawQuery<RowDataPacket>(
    `SELECT TABLE_NAME AS t FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND COLUMN_NAME = 'row_version'`,
  );
  for (const table of VERSIONED_TABLES.filter((t) => !versioned.some((r) => r.t === t))) {
    await rawExecute(`ALTER TABLE \`${table}\` ADD COLUMN row_version TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6)`);
  }

  // Settings table: migrate PK from single-column (key) to composite (user_id, key).
  // In MySQL we check if the PK already covers both columns.
  const pkRows = await rawQuery<RowDataPacket>(
    `SELECT COLUMN_NAME FROM information_schema.KEY_COLUMN_USAGE
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'settings'
       AND CONSTRAINT_NAME = 'PRIMARY' AND COLUMN_NAME = 'user_id'`,
  );
  if (pkRows.length === 0) {
    // Old schema: single-column PK on `key`. Add user_id and rebuild the PK.
    await addColumnIfMissing('settings', 'user_id', "VARCHAR(191) NOT NULL DEFAULT ''");
    await rawExecute(`ALTER TABLE settings DROP PRIMARY KEY`);
    await rawExecute(`ALTER TABLE settings ADD PRIMARY KEY (user_id, \`key\`)`);
  }

  const indexed = await rawQuery<RowDataPacket>(
    `SELECT DISTINCT TABLE_NAME AS t FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND INDEX_NAME LIKE 'idx\\_%\\_version'`,
  );
  for (const table of VERSIONED_TABLES.filter((t) => !indexed.some((r) => r.t === t))) {
    await rawExecute(`CREATE INDEX \`idx_${table}_version\` ON \`${table}\` (user_id, row_version)`);
  }

  await backfillSyncLogTimezone();
}

// One-time fix for sync_log rows written while occurred_at came from the
// column's DEFAULT NOW() (DB session timezone). New rows are stamped from the
// app clock, so shift the old ones by (app-server offset - DB offset) to put
// every row on the same basis. Guarded by a marker row so it runs exactly once
// even across concurrent cold starts (INSERT IGNORE claims it atomically).
async function backfillSyncLogTimezone(): Promise<void> {
  const MARKER = 'sync_log_occurred_at_tz_v1';
  await rawExecute(`CREATE TABLE IF NOT EXISTS schema_migrations (
    name VARCHAR(191) PRIMARY KEY,
    applied_at DATETIME DEFAULT NOW()
  )`);
  const [claim] = await getDb().execute<ResultSetHeader>(
    `INSERT IGNORE INTO schema_migrations (name) VALUES (?)`,
    [MARKER],
  );
  if (claim.affectedRows === 0) return; // already applied (or being applied)
  try {
    const [off] = await rawQuery<RowDataPacket>(
      `SELECT TIMESTAMPDIFF(MINUTE, UTC_TIMESTAMP(), NOW()) AS offset_min`,
    );
    const dbOffsetMin = Math.round(Number(off.offset_min) / 15) * 15;
    const serverOffsetMin = -new Date().getTimezoneOffset();
    const shiftMin = serverOffsetMin - dbOffsetMin;
    if (shiftMin !== 0) {
      // Only rows written before the app-clock fix shipped (0c3fd36, pushed
      // 2026-11-20 ~05:32 UTC; cutoff padded for deploy time). Old rows are
      // stored on the DB's wall clock, so express the cutoff on that basis.
      await rawExecute(
        `UPDATE sync_log SET occurred_at = occurred_at + INTERVAL ? MINUTE
         WHERE occurred_at < TIMESTAMP('2026-11-20 05:35:00') + INTERVAL ? MINUTE`,
        [shiftMin, dbOffsetMin],
      );
    }
    console.info('[db] sync_log timezone backfill applied', { dbOffsetMin, serverOffsetMin, shiftMin });
  } catch (err) {
    // Release the claim so the next init retries instead of silently skipping.
    await rawExecute(`DELETE FROM schema_migrations WHERE name = ?`, [MARKER]).catch(() => {});
    throw err;
  }
}

// ---- Row mappers ----

function parseJson<T>(value: unknown): T | undefined {
  if (value === null || value === undefined) return undefined;
  if (typeof value === 'object') return value as T; // mysql2 auto-parses JSON columns
  if (typeof value === 'string') {
    try { return JSON.parse(value) as T; } catch { return undefined; }
  }
  return undefined;
}

function dbToClass(row: Record<string, unknown>): SchoolClass {
  return {
    id: row.id as string,
    name: row.name as string,
    teacher: (row.teacher as string) || '',
    room: (row.room as string) || '',
    color: (row.color as string) || '',
    period: Number(row.period) || 0,
    startTime: (row.start_time as string) || '',
    endTime: (row.end_time as string) || '',
    days: parseJson<number[]>(row.days) ?? [],
    dayTimes: parseJson<SchoolClass['dayTimes']>(row.day_times) ?? undefined,
    semester: (row.semester as string) || '',
    source: (row.source as SchoolClass['source']) ?? undefined,
    sourceId: (row.source_id as string) || undefined,
    grade: (row.grade as string) || undefined,
    gradePercent: row.grade_percent != null ? Number(row.grade_percent) : undefined,
    categoryWeights: parseJson<Record<string, number>>(row.category_weights) ?? undefined,
    weightSource: (row.weight_source as SchoolClass['weightSource']) ?? undefined,
    isAp: Boolean(row.is_ap),
    targetPercent: row.target_percent ? Number(row.target_percent) : undefined,
    absences: row.absences != null && row.absences !== '' ? Number(row.absences) : undefined,
    tardies: row.tardies != null && row.tardies !== '' ? Number(row.tardies) : undefined,
    sortOrder: row.sort_order != null ? Number(row.sort_order) : undefined,
    schoolName: (row.school_name as string) || undefined,
  };
}

function dbToHomework(row: Record<string, unknown>): Homework {
  return {
    id: row.id as string,
    classId: (row.class_id as string) || '',
    title: (row.title as string) || '',
    description: (row.description as string) || '',
    dueDate: (row.due_date as string) || '',
    completed: Boolean(row.completed),
    stages: (() => { const s = parseStages(parseJson(row.stages)); return s.length > 0 ? s : undefined; })(),
    stageId: (row.stage_id as string) || undefined,
    dueTiming: (row.due_timing as Homework['dueTiming']) || undefined,
    priority: (row.priority as Homework['priority']) || 'medium',
    source: (row.source as Homework['source']) || 'manual',
    sourceId: (row.source_id as string) || undefined,
    score: (row.score as string) || undefined,
    category: (row.category as string) || undefined,
    flags: (row.flags as string) || undefined,
    teacherNote: (row.teacher_note as string) || undefined,
    scorePercent: (() => {
      const n = Number(row.score_percent);
      return row.score_percent != null && Number.isFinite(n) ? n : undefined;
    })(),
  };
}

function dbToExam(row: Record<string, unknown>): Exam {
  return {
    id: row.id as string,
    classId: (row.class_id as string) || '',
    title: (row.title as string) || '',
    date: (row.date as string) || '',
    startTime: (row.start_time as string) || '',
    endTime: (row.end_time as string) || '',
    location: (row.location as string) || '',
    notes: (row.notes as string) || '',
    weightPercent: row.weight_percent != null ? Number(row.weight_percent) : undefined,
  };
}

function dbToGradeHistory(row: Record<string, unknown>): GradeHistoryEntry {
  return {
    id: row.id as string,
    classId: row.class_id as string,
    gradePercent: row.grade_percent != null ? Number(row.grade_percent) : undefined,
    letter: (row.letter as string) || undefined,
    semester: (row.semester as string) || '',
    capturedAt: row.captured_at instanceof Date
      ? (row.captured_at as Date).toISOString()
      : row.captured_at as string,
  };
}

function dbToSyncLogEntry(row: Record<string, unknown>): SyncLogEntry {
  return {
    id: row.id as string,
    syncId: row.sync_id as string,
    occurredAt: row.occurred_at instanceof Date
      ? (row.occurred_at as Date).toISOString()
      : row.occurred_at as string,
    entityType: row.entity_type as SyncLogEntry['entityType'],
    entityId: row.entity_id as string,
    classId: (row.class_id as string) || undefined,
    label: row.label as string,
    changeType: row.change_type as SyncLogEntry['changeType'],
    detail: row.detail as string,
  };
}

function dbToTask(row: Record<string, unknown>): Task {
  return {
    id: row.id as string,
    title: (row.title as string) || '',
    description: (row.description as string) || '',
    dueDate: (row.due_date as string) || '',
    completed: Boolean(row.completed),
    stages: (() => { const s = parseStages(parseJson(row.stages)); return s.length > 0 ? s : undefined; })(),
    stageId: (row.stage_id as string) || undefined,
    dueTiming: (row.due_timing as Task['dueTiming']) || undefined,
    priority: (row.priority as Task['priority']) || 'medium',
    category: (row.category as string) || 'General',
    classId: (row.class_id as string) || undefined,
  };
}

function dbToDisruption(row: Record<string, unknown>): ScheduleDisruption {
  const date = (row.date as string) || '';
  const endDate = (row.end_date as string) || '';
  return {
    id: row.id as string,
    date,
    endDate: endDate && endDate !== date ? endDate : undefined,
    type: (row.type as ScheduleDisruption['type']),
    label: (row.label as string) || '',
    periodOverrides: parseJson<PeriodOverride[]>(row.period_overrides) ?? [],
    sourceDayOfWeek: row.source_day_of_week === null || row.source_day_of_week === undefined
      ? undefined
      : Number(row.source_day_of_week),
  };
}

// ---- Users ----

export interface DbUser {
  id: string;
  username: string;
  passwordHash: string;
  role: string;
}

/** [username column, username_enc column] for a new row. */
function storedUsername(id: string, username: string): [string, string | null] {
  const name = username.toLowerCase();
  if (dataMode() !== 'on') return [name, null];
  return [usernameToken(name), seal(name, 'users', 'username', id) as string];
}

function readUsername(row: { id: string; username: string; username_enc?: string | null }): string {
  return row.username_enc ? unseal(row.username_enc, 'users', 'username', row.id) : row.username;
}

function dbToUser(row: RowDataPacket): DbUser {
  return {
    id: row.id,
    username: readUsername(row as unknown as { id: string; username: string; username_enc?: string | null }),
    passwordHash: row.password_hash,
    role: row.role || 'user',
  };
}

export async function createUser(id: string, username: string, passwordHash: string): Promise<void> {
  await ensureReady();
  const [stored, sealed] = storedUsername(id, username);
  if (sealed === null) {
    await execute(`INSERT INTO users (id, username, password_hash, role) VALUES (?, ?, ?, 'user')`, [id, stored, passwordHash]);
    return;
  }
  await execute(
    `INSERT INTO users (id, username, username_enc, password_hash, role) VALUES (?, ?, ?, ?, 'user')`,
    [id, stored, sealed, passwordHash],
  );
}

/** Upsert the admin account. Takes a pre-hashed password to avoid circular imports with auth.ts. */
export async function createOrUpdateAdminUser(username: string, passwordHash: string): Promise<void> {
  const existing = await getUserByUsername(username);
  if (existing) {
    await execute(`UPDATE users SET password_hash = ?, role = 'admin' WHERE id = ?`, [passwordHash, existing.id]);
    return;
  }
  const id = uuid();
  const [stored, sealed] = storedUsername(id, username);
  await execute(
    `INSERT INTO users (id, username, username_enc, password_hash, role) VALUES (?, ?, ?, ?, 'admin')
     ON DUPLICATE KEY UPDATE password_hash = VALUES(password_hash), role = 'admin'`,
    [id, stored, sealed, passwordHash],
  );
}

// SELECT * here on purpose: the page layout looks the user up before anything
// has necessarily run the schema upgrade, so `username_enc` may not exist yet.
export async function getUserByUsername(username: string): Promise<DbUser | null> {
  await ensureReady();
  const name = username.toLowerCase();
  const rows = dataMode() === 'off'
    ? await query<RowDataPacket>(`SELECT * FROM users WHERE username = ?`, [name])
    : await query<RowDataPacket>(
        `SELECT * FROM users WHERE username = ? OR (username = ? AND username_enc IS NULL)`,
        [usernameToken(name), name],
      );
  return rows.length > 0 ? dbToUser(rows[0]) : null;
}

export async function getUserByIdWithHash(id: string): Promise<DbUser | null> {
  const rows = await query<RowDataPacket>(`SELECT * FROM users WHERE id = ?`, [id]);
  return rows.length > 0 ? dbToUser(rows[0]) : null;
}

export async function updateUserPassword(userId: string, newPasswordHash: string): Promise<void> {
  await execute(`UPDATE users SET password_hash = ? WHERE id = ?`, [newPasswordHash, userId]);
}

export async function getUserById(id: string): Promise<{ id: string; username: string; role: string } | null> {
  const user = await getUserByIdWithHash(id);
  return user ? { id: user.id, username: user.username, role: user.role } : null;
}

export interface SystemStats {
  totalUsers: number;
  activeUsersLast7Days: number;
  activeUsersLast30Days: number;
  totalClasses: number;
  totalAssignments: number;
  totalExams: number;
  totalTasks: number;
  registrationsByMonth: { month: string; count: number }[];
  userList: { username: string; registeredAt: string; lastActiveAt: string | null }[];
}

export async function getSystemStats(): Promise<SystemStats> {
  const now = new Date();
  const cutoff7 = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000).toISOString().slice(0, 19).replace('T', ' ');
  const cutoff30 = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000).toISOString().slice(0, 19).replace('T', ' ');

  const [users, active7, active30, classes, hw, exams, tasks, regByMonth, userList] = await Promise.all([
    query<RowDataPacket>(`SELECT COUNT(*) AS count FROM users WHERE role != 'admin'`),
    query<RowDataPacket>(
      `SELECT COUNT(DISTINCT s.user_id) AS count FROM sessions s JOIN users u ON u.id = s.user_id WHERE u.role != 'admin' AND s.created_at > ?`,
      [cutoff7],
    ),
    query<RowDataPacket>(
      `SELECT COUNT(DISTINCT s.user_id) AS count FROM sessions s JOIN users u ON u.id = s.user_id WHERE u.role != 'admin' AND s.created_at > ?`,
      [cutoff30],
    ),
    query<RowDataPacket>(`SELECT COUNT(*) AS count FROM classes c JOIN users u ON u.id = c.user_id WHERE u.role != 'admin'`),
    query<RowDataPacket>(`SELECT COUNT(*) AS count FROM homework h JOIN users u ON u.id = h.user_id WHERE u.role != 'admin'`),
    query<RowDataPacket>(`SELECT COUNT(*) AS count FROM exams e JOIN users u ON u.id = e.user_id WHERE u.role != 'admin'`),
    query<RowDataPacket>(`SELECT COUNT(*) AS count FROM tasks t JOIN users u ON u.id = t.user_id WHERE u.role != 'admin'`),
    query<RowDataPacket>(
      `SELECT DATE_FORMAT(created_at, '%Y-%m') AS month, COUNT(*) AS count
       FROM users WHERE role != 'admin'
       GROUP BY month ORDER BY month DESC LIMIT 12`,
    ),
    query<RowDataPacket>(
      `SELECT u.id, u.username, u.username_enc, u.created_at, MAX(s.created_at) AS last_active
       FROM users u LEFT JOIN sessions s ON s.user_id = u.id
       WHERE u.role != 'admin'
       GROUP BY u.id, u.username, u.username_enc, u.created_at ORDER BY u.created_at DESC`,
    ),
  ]);

  return {
    totalUsers: Number(users[0].count),
    activeUsersLast7Days: Number(active7[0].count),
    activeUsersLast30Days: Number(active30[0].count),
    totalClasses: Number(classes[0].count),
    totalAssignments: Number(hw[0].count),
    totalExams: Number(exams[0].count),
    totalTasks: Number(tasks[0].count),
    registrationsByMonth: regByMonth.map((r) => ({ month: r.month as string, count: Number(r.count) })),
    userList: userList.map((r) => ({
      username: readUsername(r as unknown as { id: string; username: string; username_enc?: string | null }),
      registeredAt: r.created_at instanceof Date ? (r.created_at as Date).toISOString() : (r.created_at as string),
      lastActiveAt: r.last_active
        ? (r.last_active instanceof Date ? (r.last_active as Date).toISOString() : String(r.last_active))
        : null,
    })),
  };
}

/** Permanently delete a user and every row they own across all tables. */
export async function deleteUserAndAllData(userId: string): Promise<void> {
  const connection = await getDb().getConnection();
  try {
    await connection.beginTransaction();
    for (const table of [
      'settings',
      'disruptions',
      'homework',
      'exams',
      'tasks',
      'classes',
      'sessions',
      'push_subscriptions',
      'push_queue',
      'api_tokens',
      'school_accounts',
      'grade_history',
      'archived_classes',
      'grade_sandbox',
      'sync_log',
      'powerschool_sync_status',
      'powerschool_sync_lock',
    ]) {
      try {
        await connection.execute(`DELETE FROM \`${table}\` WHERE user_id = ?`, [userId]);
      } catch (e) {
        // grade_sandbox is created lazily on first use; no table means no rows to delete.
        if (table === 'grade_sandbox' && (e as { code?: string })?.code === 'ER_NO_SUCH_TABLE') continue;
        throw e;
      }
    }
    await connection.execute(`DELETE FROM users WHERE id = ?`, [userId]);
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

// ---- Sessions ----

// Session tokens are stored as a SHA-256 hash, never raw: a leaked database
// row (backup, SQL dump, read-only DB access) can't be replayed as a login
// cookie. The browser still holds the raw token; we hash it on every lookup.
function hashSessionToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

/** How stale "last active" may get before a request writes it again. */
const SESSION_SEEN_INTERVAL_MS = 15 * 60 * 1000;

export async function createDbSession(id: string, userId: string, expiresAt: Date, device = ''): Promise<void> {
  // Opportunistic cleanup so expired sessions (which still tie a user id to a
  // row) don't pile up forever.
  await execute(`DELETE FROM sessions WHERE expires_at < NOW()`).catch(() => {});
  await ensureReady();
  const now = Date.now();
  await execute(
    `INSERT INTO sessions (id, user_id, expires_at, device, created_ms, last_seen_ms) VALUES (?, ?, ?, ?, ?, ?)`,
    [hashSessionToken(id), userId, sessionExpiry(expiresAt), sealer('sessions', userId)('device', device), now, now],
  );
}

export async function getDbSession(id: string): Promise<{ userId: string; expiresAt: Date } | null> {
  const hashed = hashSessionToken(id);
  const rows = await query<RowDataPacket>(
    `SELECT user_id, expires_at, last_seen_ms FROM sessions WHERE id = ?`,
    [hashed],
  );
  if (rows.length === 0) return null;
  const row = rows[0];
  const now = Date.now();
  let expiresAt = new Date(row.expires_at as string);
  // Using a session pushes its end back out (but never revives an ended one).
  if (expiresAt.getTime() >= now && now - Number(row.last_seen_ms ?? 0) > SESSION_SEEN_INTERVAL_MS) {
    const renewed = new Date(now + SESSION_DURATION_MS);
    try {
      await execute(`UPDATE sessions SET last_seen_ms = ?, expires_at = ? WHERE id = ?`, [now, sessionExpiry(renewed), hashed]);
      expiresAt = renewed;
    } catch {
      // Not worth failing the request over; the next one tries again.
    }
  }
  return { userId: row.user_id as string, expiresAt };
}

export async function deleteDbSession(id: string): Promise<void> {
  await execute(`DELETE FROM sessions WHERE id = ?`, [hashSessionToken(id)]);
}

export interface SessionInfo {
  /** Derived from the stored hash, so it names a session without being a way into it. */
  id: string;
  device: string;
  createdAt: number | null;
  lastSeenAt: number | null;
  current: boolean;
}

const publicSessionId = (storedId: string) => hashSessionToken(storedId).slice(0, 24);

export async function listSessions(userId: string, currentToken?: string): Promise<SessionInfo[]> {
  const rows = await query<RowDataPacket>(
    `SELECT id, device, created_ms, last_seen_ms FROM sessions WHERE user_id = ? AND expires_at >= NOW()`,
    [userId],
  );
  const current = currentToken ? hashSessionToken(currentToken) : '';
  return rows
    .map((r) => ({
      id: publicSessionId(r.id as string),
      device: (openRow('sessions', r as Record<string, unknown>, userId).device as string) || '',
      createdAt: r.created_ms != null ? Number(r.created_ms) : null,
      lastSeenAt: r.last_seen_ms != null ? Number(r.last_seen_ms) : null,
      current: r.id === current,
    }))
    .sort((a, b) => Number(b.current) - Number(a.current) || (b.lastSeenAt ?? 0) - (a.lastSeenAt ?? 0));
}

/** Signs out one of the user's sessions; false if they have none with that id. */
export async function deleteSessionById(userId: string, publicId: string): Promise<boolean> {
  const rows = await query<RowDataPacket>(`SELECT id FROM sessions WHERE user_id = ?`, [userId]);
  const match = rows.find((r) => publicSessionId(r.id as string) === publicId);
  if (!match) return false;
  await execute(`DELETE FROM sessions WHERE id = ? AND user_id = ?`, [match.id, userId]);
  return true;
}

/** Sign a user out everywhere except (optionally) the session making the request. */
export async function deleteOtherSessions(userId: string, keepToken?: string): Promise<void> {
  if (!keepToken) {
    await execute(`DELETE FROM sessions WHERE user_id = ?`, [userId]);
    return;
  }
  await execute(
    `DELETE FROM sessions WHERE user_id = ? AND id <> ?`,
    [userId, hashSessionToken(keepToken)],
  );
}

// ---- Push notifications ----

export interface PushTarget { endpoint: string; p256dh: string; auth: string }

export async function savePushSubscription(userId: string, sessionToken: string, sub: PushTarget): Promise<void> {
  await ensureReady();
  const s = sealer('push_subscriptions', userId);
  // Keyed by endpoint: a browser has one, whoever is signed in to it now.
  await execute(
    `REPLACE INTO push_subscriptions (id, user_id, session_id, endpoint, p256dh, auth) VALUES (?, ?, ?, ?, ?, ?)`,
    [hashSessionToken(sub.endpoint), userId, hashSessionToken(sessionToken), s('endpoint', sub.endpoint), s('p256dh', sub.p256dh), s('auth', sub.auth)],
  );
}

export async function deletePushSubscription(userId: string, endpoint: string): Promise<void> {
  await execute(`DELETE FROM push_subscriptions WHERE id = ? AND user_id = ?`, [hashSessionToken(endpoint), userId]);
}

/** Devices to notify — only those whose sign-in is still valid. */
export async function getPushSubscriptions(userId: string): Promise<PushTarget[]> {
  const rows = await query<RowDataPacket>(
    `SELECT p.endpoint, p.p256dh, p.auth FROM push_subscriptions p
       JOIN sessions s ON s.id = p.session_id AND s.expires_at >= NOW()
      WHERE p.user_id = ?`,
    [userId],
  );
  return rows.map((r) => openRow('push_subscriptions', r as Record<string, unknown>, userId) as unknown as PushTarget);
}

export async function getUsersWithPush(): Promise<string[]> {
  const rows = await query<RowDataPacket>(`SELECT DISTINCT user_id FROM push_subscriptions`);
  return rows.map((r) => r.user_id as string);
}

export async function getQueuedPush(userId: string): Promise<{ tag: 'grades' | 'missing'; names: string[] }[]> {
  const rows = await query<RowDataPacket>(`SELECT tag, names FROM push_queue WHERE user_id = ?`, [userId]);
  return rows.map((r) => ({
    tag: r.tag as 'grades' | 'missing',
    names: parseJson<string[]>(openRow('push_queue', r as Record<string, unknown>, userId).names) ?? [],
  }));
}

export async function setQueuedPush(userId: string, tag: string, names: string[]): Promise<void> {
  await ensureReady();
  await execute(`REPLACE INTO push_queue (user_id, tag, names) VALUES (?, ?, ?)`, [userId, tag, sealer('push_queue', userId)('names', JSON.stringify(names))]);
}

export async function deleteQueuedPush(userId: string, tag: string): Promise<void> {
  await execute(`DELETE FROM push_queue WHERE user_id = ? AND tag = ?`, [userId, tag]);
}

/** The server's own push keys, made on first use. */
export async function getVapidKeys(): Promise<{ publicKey: string; privateKey: string }> {
  const read = async () => (await query<RowDataPacket>(`SELECT value FROM app_secrets WHERE name = 'vapid'`))[0]?.value as string | undefined;
  let stored = await read();
  if (!stored) {
    const made = webpush.generateVAPIDKeys();
    // If another instance got there first, its keys win.
    await execute(`INSERT IGNORE INTO app_secrets (name, value) VALUES ('vapid', ?)`, [encryptCredential(JSON.stringify(made))]);
    stored = (await read())!;
  }
  return JSON.parse(decryptCredential(stored));
}

// ---- API tokens ----

export interface ApiTokenRecord {
  id: string;
  name: string;
  hint: string;
  scope: 'read' | 'write';
  kind: 'api' | 'mcp';
  createdAt: number;
  expiresAt: number;
  lastUsedAt: number | null;
}

export async function createApiToken(t: {
  id: string; userId: string; name: string; tokenHash: string; hint: string;
  scope: 'read' | 'write'; kind: 'api' | 'mcp'; createdAt: number; expiresAt: number;
}): Promise<void> {
  await ensureReady();
  await execute(
    `INSERT INTO api_tokens (id, user_id, name, token_hash, token_hint, scope, kind, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [t.id, t.userId, seal(t.name, 'api_tokens', 'name', t.userId), t.tokenHash, t.hint, t.scope, t.kind, t.createdAt, t.expiresAt],
  );
}

/** Look a token up by the SHA-256 of its raw value. Expired rows are ignored. */
export async function findApiTokenByHash(tokenHash: string): Promise<
  { id: string; userId: string; scope: 'read' | 'write'; kind: 'api' | 'mcp'; lastUsedAt: number | null } | null
> {
  const rows = await query<RowDataPacket>(
    `SELECT t.id, t.user_id, t.scope, t.kind, t.last_used_at
       FROM api_tokens t JOIN users u ON u.id = t.user_id
      WHERE t.token_hash = ? AND t.expires_at > ?`,
    [tokenHash, Date.now()],
  );
  if (rows.length === 0) return null;
  const r = rows[0];
  return {
    id: r.id as string,
    userId: r.user_id as string,
    scope: r.scope === 'write' ? 'write' : 'read',
    kind: r.kind === 'mcp' ? 'mcp' : 'api',
    lastUsedAt: r.last_used_at === null ? null : Number(r.last_used_at),
  };
}

export async function touchApiToken(id: string): Promise<void> {
  await execute(`UPDATE api_tokens SET last_used_at = ? WHERE id = ?`, [Date.now(), id]);
}

export async function listApiTokens(userId: string): Promise<ApiTokenRecord[]> {
  const rows = await query<RowDataPacket>(
    `SELECT id, name, token_hint, scope, kind, created_at, expires_at, last_used_at
       FROM api_tokens WHERE user_id = ? AND expires_at > ? ORDER BY created_at DESC`,
    [userId, Date.now()],
  );
  return rows.map((r) => ({
    id: r.id as string,
    name: unseal(r.name as string, 'api_tokens', 'name', userId),
    hint: r.token_hint as string,
    scope: r.scope === 'write' ? 'write' : 'read',
    kind: r.kind === 'mcp' ? 'mcp' : 'api',
    createdAt: Number(r.created_at),
    expiresAt: Number(r.expires_at),
    lastUsedAt: r.last_used_at === null ? null : Number(r.last_used_at),
  }));
}

/** Revoke one token — scoped to its owner, so one user can never revoke another's. */
export async function revokeApiToken(userId: string, id: string): Promise<boolean> {
  const [res] = await getDb().execute<ResultSetHeader>(
    `DELETE FROM api_tokens WHERE id = ? AND user_id = ?`,
    [id, userId],
  );
  return res.affectedRows > 0;
}

export async function revokeAllApiTokens(userId: string): Promise<void> {
  await execute(`DELETE FROM api_tokens WHERE user_id = ?`, [userId]);
}

// ---- Classes ----

export async function getClasses(userId: string): Promise<SchoolClass[]> {
  // sort_order (if the user has dragged to reorder) wins; classes that
  // have never been reordered (sort_order IS NULL) sort last by that
  // first clause and fall back to the original period/name ordering.
  const rows = await query<RowDataPacket>(
    `SELECT * FROM classes WHERE user_id = ?`,
    [userId],
  );
  // Sorted here: period and name are encrypted, so SQL can't order by them.
  return rows
    .map((r) => dbToClass(openRow('classes', r as Record<string, unknown>, userId)))
    .sort((a, b) =>
      (a.sortOrder ?? Number.MAX_SAFE_INTEGER) - (b.sortOrder ?? Number.MAX_SAFE_INTEGER)
      || a.period - b.period
      || compareText(a.name, b.name));
}

/** Persists the user's drag-to-reorder result on the Classes page — orderedIds must be that user's full class list. */
export async function setClassOrder(userId: string, orderedIds: string[]): Promise<void> {
  if (orderedIds.length === 0) return;
  await runWrites(
    orderedIds.map((id, index) => ({
      sql: `UPDATE classes SET sort_order = ? WHERE id = ? AND user_id = ?`,
      params: [index, id, userId],
    })),
  );
}

export async function getClassById(id: string, userId: string): Promise<SchoolClass | null> {
  const rows = await query<RowDataPacket>(
    `SELECT * FROM classes WHERE id = ? AND user_id = ?`,
    [id, userId],
  );
  return rows.length > 0 ? dbToClass(openRow('classes', rows[0] as Record<string, unknown>, userId)) : null;
}

export async function addClass(c: SchoolClass, userId: string): Promise<void> {
  await ensureReady();
  const s = sealer('classes', userId);
  await execute(
    `INSERT INTO classes (id, user_id, name, teacher, room, color, period, start_time, end_time, days, day_times, semester, source, source_id, grade, grade_percent, category_weights, weight_source, is_ap, school_name)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      c.id, userId, s('name', c.name), s('teacher', c.teacher), s('room', c.room), c.color, s('period', c.period),
      s('start_time', c.startTime), s('end_time', c.endTime), s('days', JSON.stringify(c.days)),
      s('day_times', c.dayTimes ? JSON.stringify(c.dayTimes) : null),
      s('semester', c.semester), c.source ?? null, s('source_id', c.sourceId),
      s('grade', c.grade), s('grade_percent', c.gradePercent),
      s('category_weights', c.categoryWeights ? JSON.stringify(c.categoryWeights) : null),
      c.weightSource ?? null,
      c.isAp ?? detectApFromName(c.name) ? 1 : 0,
      s('school_name', c.schoolName),
    ],
  );
}

export async function updateClass(c: SchoolClass, userId: string): Promise<void> {
  await ensureReady();
  const s = sealer('classes', userId);
  if (c.dayTimes === undefined) {
    await execute(
      `UPDATE classes SET
         name = ?, teacher = ?, room = ?, color = ?, period = ?,
         start_time = ?, end_time = ?, days = ?,
         semester = ?, source = ?, source_id = ?, grade = ?,
         grade_percent = ?, category_weights = ?, weight_source = ?, is_ap = ?, school_name = ?
       WHERE id = ? AND user_id = ?`,
      [
        s('name', c.name), s('teacher', c.teacher), s('room', c.room), c.color, s('period', c.period),
        s('start_time', c.startTime), s('end_time', c.endTime), s('days', JSON.stringify(c.days)),
        s('semester', c.semester), c.source ?? null, s('source_id', c.sourceId), s('grade', c.grade),
        s('grade_percent', c.gradePercent),
        s('category_weights', c.categoryWeights ? JSON.stringify(c.categoryWeights) : null),
        c.weightSource ?? null, c.isAp ?? false ? 1 : 0, s('school_name', c.schoolName),
        c.id, userId,
      ],
    );
  } else {
    await execute(
      `UPDATE classes SET
         name = ?, teacher = ?, room = ?, color = ?, period = ?,
         start_time = ?, end_time = ?, days = ?, day_times = ?,
         semester = ?, source = ?, source_id = ?, grade = ?,
         grade_percent = ?, category_weights = ?, weight_source = ?, is_ap = ?, school_name = ?
       WHERE id = ? AND user_id = ?`,
      [
        s('name', c.name), s('teacher', c.teacher), s('room', c.room), c.color, s('period', c.period),
        s('start_time', c.startTime), s('end_time', c.endTime), s('days', JSON.stringify(c.days)),
        s('day_times', c.dayTimes ? JSON.stringify(c.dayTimes) : null),
        s('semester', c.semester), c.source ?? null, s('source_id', c.sourceId), s('grade', c.grade),
        s('grade_percent', c.gradePercent),
        s('category_weights', c.categoryWeights ? JSON.stringify(c.categoryWeights) : null),
        c.weightSource ?? null, c.isAp ?? false ? 1 : 0, s('school_name', c.schoolName),
        c.id, userId,
      ],
    );
  }
}

/** Sets or (with null) clears a class's target grade. */
export async function setClassTarget(userId: string, id: string, target: number | null): Promise<void> {
  await ensureReady();
  await execute(
    `UPDATE classes SET target_percent = ? WHERE id = ? AND user_id = ?`,
    [sealer('classes', userId)('target_percent', target), id, userId],
  );
}

export async function deleteClass(id: string, userId: string): Promise<void> {
  await execute(`DELETE FROM classes WHERE id = ? AND user_id = ?`, [id, userId]);
  await execute(`DELETE FROM grade_sandbox WHERE class_id = ? AND user_id = ?`, [id, userId]).catch(() => {});
}

// ---- Homework ----

export async function getHomework(userId: string): Promise<Homework[]> {
  const rows = await query<RowDataPacket>(
    `SELECT * FROM homework WHERE user_id = ?`,
    [userId],
  );
  return rows
    .map((r) => dbToHomework(openRow('homework', r as Record<string, unknown>, userId)))
    .sort((a, b) => compareText(a.dueDate, b.dueDate) || compareText(a.title, b.title));
}

export async function addHomework(h: Homework, userId: string): Promise<void> {
  await ensureReady();
  const s = sealer('homework', userId);
  await execute(
    `INSERT INTO homework (id, user_id, class_id, title, description, due_date, completed, stage_id, stages, due_timing, priority, source, source_id, score, category, flags, teacher_note, score_percent)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      h.id, userId, h.classId, s('title', h.title), s('description', h.description), s('due_date', h.dueDate),
      h.completed ? 1 : 0, h.stageId ?? null,
      s('stages', h.stages?.length ? JSON.stringify(h.stages) : null),
      h.dueTiming ?? null,
      h.priority, h.source, s('source_id', h.sourceId),
      s('score', h.score), s('category', h.category), s('flags', h.flags),
      s('teacher_note', h.teacherNote), s('score_percent', h.scorePercent),
    ],
  );
}

export async function updateHomework(h: Homework, userId: string): Promise<void> {
  await ensureReady();
  const s = sealer('homework', userId);
  await execute(
    `UPDATE homework SET
       class_id = ?, title = ?, description = ?, due_date = ?,
       completed = ?, stage_id = ?,
       stages = ?, due_timing = ?, priority = ?,
       source = ?, source_id = ?, score = ?,
       category = ?, flags = ?, teacher_note = ?,
       score_percent = ?
     WHERE id = ? AND user_id = ?`,
    [
      h.classId, s('title', h.title), s('description', h.description), s('due_date', h.dueDate),
      h.completed ? 1 : 0, h.stageId ?? null,
      s('stages', h.stages?.length ? JSON.stringify(h.stages) : null),
      h.dueTiming ?? null, h.priority,
      h.source, s('source_id', h.sourceId), s('score', h.score),
      s('category', h.category), s('flags', h.flags), s('teacher_note', h.teacherNote),
      s('score_percent', h.scorePercent),
      h.id, userId,
    ],
  );
}

export async function deleteHomework(id: string, userId: string): Promise<void> {
  await execute(`DELETE FROM homework WHERE id = ? AND user_id = ?`, [id, userId]);
}

export async function deleteHomeworkBatch(ids: string[], userId: string): Promise<number> {
  if (ids.length === 0) return 0;
  const { clause, params } = inClause(ids);
  await execute(`DELETE FROM homework WHERE id ${clause} AND user_id = ?`, [...params, userId]);
  return ids.length;
}

// ---- Exams ----

export async function getExams(userId: string): Promise<Exam[]> {
  const rows = await query<RowDataPacket>(
    `SELECT * FROM exams WHERE user_id = ?`,
    [userId],
  );
  return rows
    .map((r) => dbToExam(openRow('exams', r as Record<string, unknown>, userId)))
    .sort((a, b) => compareText(a.date, b.date) || compareText(a.startTime, b.startTime));
}

export async function addExam(e: Exam, userId: string): Promise<void> {
  await ensureReady();
  const s = sealer('exams', userId);
  await execute(
    `INSERT INTO exams (id, user_id, class_id, title, date, start_time, end_time, location, notes, weight_percent)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [e.id, userId, e.classId, s('title', e.title), s('date', e.date), s('start_time', e.startTime), s('end_time', e.endTime), s('location', e.location), s('notes', e.notes), s('weight_percent', e.weightPercent)],
  );
}

export async function updateExam(e: Exam, userId: string): Promise<void> {
  await ensureReady();
  const s = sealer('exams', userId);
  await execute(
    `UPDATE exams SET
       class_id = ?, title = ?, date = ?,
       start_time = ?, end_time = ?,
       location = ?, notes = ?, weight_percent = ?
     WHERE id = ? AND user_id = ?`,
    [e.classId, s('title', e.title), s('date', e.date), s('start_time', e.startTime), s('end_time', e.endTime), s('location', e.location), s('notes', e.notes), s('weight_percent', e.weightPercent), e.id, userId],
  );
}

export async function deleteExam(id: string, userId: string): Promise<void> {
  await execute(`DELETE FROM exams WHERE id = ? AND user_id = ?`, [id, userId]);
}

// ---- Tasks ----

export async function getTasks(userId: string): Promise<Task[]> {
  const rows = await query<RowDataPacket>(
    `SELECT * FROM tasks WHERE user_id = ?`,
    [userId],
  );
  return rows
    .map((r) => dbToTask(openRow('tasks', r as Record<string, unknown>, userId)))
    .sort((a, b) => compareText(a.dueDate, b.dueDate) || compareText(a.title, b.title));
}

export async function addTask(t: Task, userId: string): Promise<void> {
  await ensureReady();
  const s = sealer('tasks', userId);
  await execute(
    `INSERT INTO tasks (id, user_id, title, description, due_date, completed, stage_id, stages, due_timing, priority, category, class_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      t.id, userId, s('title', t.title), s('description', t.description), s('due_date', t.dueDate),
      t.completed ? 1 : 0, t.stageId ?? null,
      s('stages', t.stages?.length ? JSON.stringify(t.stages) : null),
      t.dueTiming ?? null, t.priority, s('category', t.category), t.classId ?? null,
    ],
  );
}

export async function updateTask(t: Task, userId: string): Promise<void> {
  await ensureReady();
  const s = sealer('tasks', userId);
  await execute(
    `UPDATE tasks SET
       title = ?, description = ?, due_date = ?,
       completed = ?, stage_id = ?,
       stages = ?, due_timing = ?,
       priority = ?, category = ?, class_id = ?
     WHERE id = ? AND user_id = ?`,
    [
      s('title', t.title), s('description', t.description), s('due_date', t.dueDate),
      t.completed ? 1 : 0, t.stageId ?? null,
      s('stages', t.stages?.length ? JSON.stringify(t.stages) : null),
      t.dueTiming ?? null,
      t.priority, s('category', t.category), t.classId ?? null,
      t.id, userId,
    ],
  );
}

export async function deleteTask(id: string, userId: string): Promise<void> {
  await execute(`DELETE FROM tasks WHERE id = ? AND user_id = ?`, [id, userId]);
}

export async function deleteTasksBatch(ids: string[], userId: string): Promise<number> {
  if (ids.length === 0) return 0;
  const { clause, params } = inClause(ids);
  await execute(`DELETE FROM tasks WHERE id ${clause} AND user_id = ?`, [...params, userId]);
  return ids.length;
}

// ---- Disruptions ----

export async function getDisruptions(userId: string): Promise<ScheduleDisruption[]> {
  const rows = await query<RowDataPacket>(
    `SELECT * FROM disruptions WHERE user_id = ?`,
    [userId],
  );
  return rows
    .map((r) => dbToDisruption(openRow('disruptions', r as Record<string, unknown>, userId)))
    .sort((a, b) => compareText(a.date, b.date));
}

export async function addDisruption(d: ScheduleDisruption, userId: string): Promise<void> {
  await ensureReady();
  const s = sealer('disruptions', userId);
  await execute(
    `INSERT INTO disruptions (id, user_id, date, end_date, type, label, period_overrides, source_day_of_week)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [d.id, userId, s('date', d.date), s('end_date', d.endDate || d.date), d.type, s('label', d.label), s('period_overrides', JSON.stringify(d.periodOverrides)), s('source_day_of_week', d.sourceDayOfWeek)],
  );
}

export async function updateDisruption(d: ScheduleDisruption, userId: string): Promise<void> {
  await ensureReady();
  const s = sealer('disruptions', userId);
  await execute(
    `UPDATE disruptions SET
       date = ?, end_date = ?, type = ?, label = ?,
       period_overrides = ?, source_day_of_week = ?
     WHERE id = ? AND user_id = ?`,
    [s('date', d.date), s('end_date', d.endDate || d.date), d.type, s('label', d.label), s('period_overrides', JSON.stringify(d.periodOverrides)), s('source_day_of_week', d.sourceDayOfWeek), d.id, userId],
  );
}

export async function deleteDisruption(id: string, userId: string): Promise<void> {
  await execute(`DELETE FROM disruptions WHERE id = ? AND user_id = ?`, [id, userId]);
}

// ---- Settings ----

// Credential keys are managed via getPowerSchoolCredentials and must never be
// returned through the generic settings bag (the password is stored encrypted,
// and even the ciphertext should not be shipped to the client).
// The username is excluded too: it's stored encrypted (and is the student's ID),
// and /api/setup already returns the decrypted value to its owner.
const CREDENTIAL_SETTING_KEYS = new Set(['powerschoolPassword', 'powerschoolUsername']);

export async function getSettings(userId: string): Promise<Partial<AppSettings>> {
  const rows = await query<RowDataPacket>(
    `SELECT \`key\`, value FROM settings WHERE user_id = ?`,
    [userId],
  );
  const settings: Record<string, unknown> = {};
  for (const row of rows) {
    const key = row.key as string;
    if (CREDENTIAL_SETTING_KEYS.has(key)) continue;
    const value = unseal(row.value as string, 'settings', 'value', userId);
    if (key === 'lunchTimes' && value) {
      try { settings[key] = JSON.parse(value); } catch { settings[key] = value; }
    } else {
      settings[key] = value;
    }
  }
  return settings as Partial<AppSettings>;
}

export async function setSetting(key: string, value: string, userId: string): Promise<void> {
  await ensureReady();
  await execute(
    `INSERT INTO settings (user_id, \`key\`, value) VALUES (?, ?, ?)
     ON DUPLICATE KEY UPDATE value = VALUES(value)`,
    [userId, key, seal(value, 'settings', 'value', userId)],
  );
}

export async function setSettingsBatch(entries: [string, string][], userId: string): Promise<void> {
  await ensureReady();
  if (entries.length === 0) return;
  await runWrites(
    entries.map(([key, value]) => ({
      sql: `INSERT INTO settings (user_id, \`key\`, value) VALUES (?, ?, ?)
            ON DUPLICATE KEY UPDATE value = VALUES(value)`,
      params: [userId, key, seal(value, 'settings', 'value', userId)],
    })),
  );
}

/**
 * Cross-user scan for the daily scheduled-sync cron: every user whose stored
 * `powerschoolAutoSync` setting is enabled.
 */
export async function getUsersWithAutoSyncEnabled(): Promise<string[]> {
  // Scheduled sync is opt-out: every user with a saved PowerSchool login is
  // synced unless they explicitly turned it off. (Previously only users with
  // an explicit enabled:true row were picked up, so anyone who connected
  // PowerSchool before the opt-out default shipped — whose Settings toggle
  // showed ON — was silently never synced.)
  const connected = await query<RowDataPacket>(
    `SELECT DISTINCT user_id FROM settings WHERE \`key\` = 'powerschoolPassword' AND value <> ''`,
  );
  const prefs = await query<RowDataPacket>(
    `SELECT user_id, value FROM settings WHERE \`key\` = 'powerschoolAutoSync'`,
  );
  const optedOut = new Set<string>();
  let malformedRows = 0;
  for (const row of prefs) {
    try {
      const parsed = JSON.parse(unseal(row.value as string, 'settings', 'value', row.user_id as string) || '{}') as { enabled?: unknown };
      if (!parsed.enabled) optedOut.add(row.user_id as string);
    } catch {
      malformedRows++; // malformed value — treat as no explicit choice (stays enabled)
    }
  }
  // Least-recently-synced first: the cron has a time budget, so when it can't
  // reach everyone, the users it skips should be the ones synced most
  // recently — not always the same people at the end of the list.
  const lastRun = await query<RowDataPacket>(`SELECT user_id, finished_at FROM powerschool_sync_status`);
  const finishedAt = new Map(lastRun.map((r) => [r.user_id as string, r.finished_at ? new Date(r.finished_at as string).getTime() : 0]));
  const due = connected
    .map((r) => r.user_id as string)
    .filter((id) => !optedOut.has(id))
    .sort((a, b) => (finishedAt.get(a) ?? 0) - (finishedAt.get(b) ?? 0));
  console.info('[PowerSchool cron] auto-sync selection', {
    connectedUsers: connected.length,
    optedOut: optedOut.size,
    malformedRows,
    matchedUsers: due.length,
  });
  return due;
}

export async function deleteSetting(key: string, userId: string): Promise<void> {
  await execute(`DELETE FROM settings WHERE user_id = ? AND \`key\` = ?`, [userId, key]);
}

// ---- Credential encryption (AES-256-GCM, fixed-key) ----
// Used for at-rest encryption of per-user secrets (e.g. PowerSchool password)
// stored in the settings table. Unlike crypto.ts (passphrase + per-record salt),
// this derives a single fixed key from an environment secret so values can be
// transparently decrypted server-side without a user-supplied passphrase.
// Output format: base64( iv[12] | authTag[16] | ciphertext ).

const CRED_ALGORITHM = 'aes-256-gcm';
const CRED_IV_LENGTH = 12;
const CRED_TAG_LENGTH = 16;

let warnedMissingCredentialKey = false;

function deriveKey(secret: string): Buffer {
  // Derive a stable 32-byte key from whatever secret is available.
  return crypto.createHash('sha256').update(secret).digest();
}

function credentialKey(): Buffer {
  if (!process.env.CREDENTIAL_KEY && !warnedMissingCredentialKey) {
    // Once per process, not once per encrypt/decrypt call — this runs on
    // every PowerSchool credential read/write. Still falls back to deriving
    // from DATABASE_URL so a deployment relying on that keeps working.
    warnedMissingCredentialKey = true;
    console.warn('[SECURITY] CREDENTIAL_KEY is not set — falling back to deriving the PowerSchool-password encryption key from DATABASE_URL. Set a dedicated CREDENTIAL_KEY (e.g. `openssl rand -hex 32`) so rotating the database URL does not also silently break decryption of every stored PowerSchool password.');
  }
  return deriveKey(process.env.CREDENTIAL_KEY || process.env.DATABASE_URL || '');
}

/**
 * Key used before CREDENTIAL_KEY was set (derived from DATABASE_URL). Only
 * consulted on decrypt, and only when a dedicated key is now configured, so
 * switching an existing deployment onto CREDENTIAL_KEY doesn't strand every
 * previously-saved PowerSchool login.
 */
function legacyCredentialKey(): Buffer | null {
  if (!process.env.CREDENTIAL_KEY || !process.env.DATABASE_URL) return null;
  return deriveKey(process.env.DATABASE_URL);
}

export function encryptCredential(plaintext: string): string {
  const iv = crypto.randomBytes(CRED_IV_LENGTH);
  const cipher = crypto.createCipheriv(CRED_ALGORITHM, credentialKey(), iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return Buffer.concat([iv, authTag, encrypted]).toString('base64');
}

function decryptWithKey(packed: Buffer, key: Buffer): string {
  const iv = packed.subarray(0, CRED_IV_LENGTH);
  const authTag = packed.subarray(CRED_IV_LENGTH, CRED_IV_LENGTH + CRED_TAG_LENGTH);
  const data = packed.subarray(CRED_IV_LENGTH + CRED_TAG_LENGTH);
  const decipher = crypto.createDecipheriv(CRED_ALGORITHM, key, iv);
  decipher.setAuthTag(authTag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
}

export function decryptCredential(ciphertext: string): string {
  const packed = Buffer.from(ciphertext, 'base64');
  if (packed.length < CRED_IV_LENGTH + CRED_TAG_LENGTH + 1) {
    throw new Error('Invalid credential ciphertext.');
  }
  try {
    return decryptWithKey(packed, credentialKey());
  } catch (err) {
    const legacy = legacyCredentialKey();
    if (!legacy) throw err;
    return decryptWithKey(packed, legacy);
  }
}

// The PowerSchool login name is usually the student's ID/S-number, so it's
// treated as student PII and encrypted at rest too. Values written before this
// change are plain text; the "enc1:" prefix tells the two apart so old rows
// still read correctly and are upgraded the next time they're read.
const ENCRYPTED_FIELD_PREFIX = 'enc1:';

function encryptField(plaintext: string): string {
  return plaintext ? ENCRYPTED_FIELD_PREFIX + encryptCredential(plaintext) : plaintext;
}

function decryptField(stored: string): { value: string; wasPlaintext: boolean } {
  if (!stored) return { value: '', wasPlaintext: false };
  if (!stored.startsWith(ENCRYPTED_FIELD_PREFIX)) return { value: stored, wasPlaintext: true };
  try {
    return { value: decryptCredential(stored.slice(ENCRYPTED_FIELD_PREFIX.length)), wasPlaintext: false };
  } catch {
    return { value: '', wasPlaintext: false };
  }
}

// ---- PowerSchool credentials (per-user, username + password encrypted at rest) ----

export interface PowerSchoolCredentials {
  url: string;
  username: string;
  password: string;
}

export async function getPowerSchoolCredentials(userId: string): Promise<PowerSchoolCredentials> {
  const rows = await query<RowDataPacket>(
    `SELECT \`key\`, value FROM settings
     WHERE user_id = ? AND \`key\` IN ('powerschoolUrl', 'powerschoolUsername', 'powerschoolPassword')`,
    [userId],
  );
  let url = '';
  let username = '';
  let password = '';
  for (const row of rows) {
    const key = row.key as string;
    const value = unseal((row.value as string) ?? '', 'settings', 'value', userId);
    if (key === 'powerschoolUrl') url = value;
    else if (key === 'powerschoolUsername') {
      const d = decryptField(value);
      // An out-of-date sync runner can re-wrap an already encrypted value; peel that too.
      username = looksEncrypted(d.value) ? unseal(d.value, 'settings', 'value', userId) : d.value;
      if (d.wasPlaintext && username) {
        // Best-effort upgrade of a legacy plaintext row; never fail a read over it.
        execute(
          `UPDATE settings SET value = ? WHERE user_id = ? AND \`key\` = 'powerschoolUsername'`,
          [seal(encryptField(username), 'settings', 'value', userId), userId],
        ).catch(() => {});
      }
    }
    else if (key === 'powerschoolPassword' && value) {
      try {
        password = decryptCredential(value);
      } catch {
        // Corrupt or key-rotated ciphertext — treat as unset rather than throwing.
        password = '';
      }
    }
  }
  return { url, username, password };
}

export async function setPowerSchoolCredentials(
  userId: string,
  url: string,
  username: string,
  password: string,
): Promise<void> {
  await ensureReady();
  const s = (v: string) => seal(v, 'settings', 'value', userId);
  const upsertSql = `INSERT INTO settings (user_id, \`key\`, value) VALUES (?, ?, ?)
                     ON DUPLICATE KEY UPDATE value = VALUES(value)`;
  await runWrites([
    { sql: upsertSql, params: [userId, 'powerschoolUrl', s(url)] },
    { sql: upsertSql, params: [userId, 'powerschoolUsername', s(encryptField(username))] },
    { sql: upsertSql, params: [userId, 'powerschoolPassword', s(encryptCredential(password))] },
  ]);
}

export async function clearPowerSchoolCredentials(userId: string): Promise<void> {
  await execute(
    `DELETE FROM settings WHERE user_id = ? AND \`key\` IN ('powerschoolUrl', 'powerschoolUsername', 'powerschoolPassword')`,
    [userId],
  );
}

// ---- Additional schools (secondary to the one-school default) ----
// A separate table/path from the primary PowerSchool login above — see the
// doc comment on the school_accounts CREATE TABLE in initializeDatabase for
// why this is kept independent rather than folded into the same storage.

export interface SchoolAccount {
  id: string;
  schoolName: string;
  url: string;
  username: string;
  password: string;
  /** 'rejected' = PowerSchool refused the password; scheduled sync stops trying. */
  lastStatus?: 'success' | 'error' | 'rejected';
  lastSyncedAt?: number;
}

export async function setSchoolSyncResult(userId: string, id: string, status: NonNullable<SchoolAccount['lastStatus']>): Promise<void> {
  await execute(`UPDATE school_accounts SET last_status = ?, last_synced_at = ? WHERE id = ? AND user_id = ?`, [status, Date.now(), id, userId]);
}

export async function getSchoolAccounts(userId: string): Promise<SchoolAccount[]> {
  const rows = await query<RowDataPacket>(
    `SELECT * FROM school_accounts WHERE user_id = ? ORDER BY created_at ASC`,
    [userId],
  );
  return rows.map((row) => openRow('school_accounts', row as Record<string, unknown>, userId)).map((r) => ({
    id: r.id as string,
    schoolName: (r.school_name as string) || '',
    url: (r.url as string) || '',
    username: decryptField((r.username as string) || '').value,
    password: (() => {
      const raw = r.password as string;
      if (!raw) return '';
      try { return decryptCredential(raw); } catch { return ''; }
    })(),
    lastStatus: (r.last_status as SchoolAccount['lastStatus']) || undefined,
    lastSyncedAt: r.last_synced_at ? Number(r.last_synced_at) : undefined,
  }));
}

export async function addSchoolAccount(
  userId: string,
  schoolName: string,
  url: string,
  username: string,
  password: string,
): Promise<string> {
  await ensureReady();
  const s = sealer('school_accounts', userId);
  const id = uuid();
  await execute(
    `INSERT INTO school_accounts (id, user_id, school_name, url, username, password) VALUES (?, ?, ?, ?, ?, ?)`,
    [id, userId, s('school_name', schoolName), s('url', url), s('username', encryptField(username)), s('password', encryptCredential(password))],
  );
  return id;
}

/** `password` left blank keeps the previously-saved one, matching the primary PowerSchool form's convention. */
export async function updateSchoolAccount(
  userId: string,
  id: string,
  schoolName: string,
  url: string,
  username: string,
  password: string,
): Promise<void> {
  await ensureReady();
  const s = sealer('school_accounts', userId);
  // Classes are tied to a school by name, so a rename has to carry them along.
  const previous = (await getSchoolAccounts(userId)).find((a) => a.id === id);
  if (previous && previous.schoolName !== schoolName) {
    const tagged = (await getClasses(userId)).filter((c) => c.schoolName && compareText(c.schoolName, previous.schoolName) === 0);
    await runWrites(tagged.map((c) => ({
      sql: `UPDATE classes SET school_name = ? WHERE id = ? AND user_id = ?`,
      params: [seal(schoolName, 'classes', 'school_name', userId), c.id, userId],
    })));
  }
  if (password) {
    await execute(
      `UPDATE school_accounts SET school_name = ?, url = ?, username = ?, password = ?, last_status = NULL WHERE id = ? AND user_id = ?`,
      [s('school_name', schoolName), s('url', url), s('username', encryptField(username)), s('password', encryptCredential(password)), id, userId],
    );
  } else {
    await execute(
      `UPDATE school_accounts SET school_name = ?, url = ?, username = ? WHERE id = ? AND user_id = ?`,
      [s('school_name', schoolName), s('url', url), s('username', encryptField(username)), id, userId],
    );
  }
}

export async function deleteSchoolAccount(userId: string, id: string): Promise<void> {
  await execute(`DELETE FROM school_accounts WHERE id = ? AND user_id = ?`, [id, userId]);
  // Classes tagged with this school are kept (not deleted) — just orphaned
  // from any further auto-sync for that account. The user still manually
  // owns and can edit/delete them like any other class.
}

/**
 * Sync for an ADDITIONAL school. Merges through the same code as the primary
 * login, scoped to this school's name, so what the student changed (checked-off
 * items, colours, meeting times) survives. A scrape that found nothing leaves
 * the stored data alone.
 */
export async function replaceSchoolAccountData(
  userId: string,
  schoolName: string,
  classes: SchoolClass[],
  homework: Homework[],
): Promise<{ classCount: number; homeworkCount: number }> {
  if (classes.length === 0) return { classCount: 0, homeworkCount: 0 };
  const scope = { school: schoolName, into: [] as Write[] };
  const { idMap } = await syncClassesFromSource('powerschool', classes, userId, '', scope);
  const mapped = homework.flatMap((h) => {
    const classId = idMap.get(h.classId);
    return classId ? [{ ...h, classId }] : [];
  });
  if (mapped.length > 0) await syncHomeworkFromSource('powerschool', mapped, userId, '', scope);
  await runWrites(scope.into);
  return { classCount: classes.length, homeworkCount: mapped.length };
}

// ---- Grade sandbox (pretend grades) ----

export type GradeSandboxOverrides = Record<string, number>;

/** Every class's saved pretend grades: { classId: { assignmentKey: percent } }. */
export async function getGradeSandboxes(userId: string): Promise<Record<string, GradeSandboxOverrides>> {
  const rows = await query<RowDataPacket>(
    `SELECT class_id, overrides FROM grade_sandbox WHERE user_id = ?`,
    [userId],
  );
  const out: Record<string, GradeSandboxOverrides> = {};
  for (const r of rows) {
    const o = parseJson<GradeSandboxOverrides>(unseal(r.overrides, 'grade_sandbox', 'overrides', userId));
    if (o && Object.keys(o).length > 0) out[r.class_id as string] = o;
  }
  return out;
}

/** Saves a class's pretend grades; an empty object clears them. Returns false if the class isn't the user's. */
export async function setGradeSandbox(userId: string, classId: string, overrides: GradeSandboxOverrides): Promise<boolean> {
  const own = await query<RowDataPacket>(`SELECT id FROM classes WHERE id = ? AND user_id = ?`, [classId, userId]);
  if (own.length === 0) return false;
  if (Object.keys(overrides).length === 0) {
    await execute(`DELETE FROM grade_sandbox WHERE user_id = ? AND class_id = ?`, [userId, classId]);
    return true;
  }
  await execute(
    `INSERT INTO grade_sandbox (user_id, class_id, overrides, updated_at) VALUES (?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE overrides = VALUES(overrides), updated_at = VALUES(updated_at)`,
    [userId, classId, seal(JSON.stringify(overrides), 'grade_sandbox', 'overrides', userId), Date.now()],
  );
  return true;
}

// ---- Full-account export / import (Settings → Backup) ----

export interface AccountDump {
  settings: Record<string, string>;
  powerschool: { url: string; username: string } | null;
  classes: SchoolClass[];
  homework: Homework[];
  exams: Exam[];
  tasks: Task[];
  disruptions: ScheduleDisruption[];
  gradeHistory: GradeHistoryEntry[];
  archivedClasses: ArchivedClass[];
  syncLog: SyncLogEntry[];
  gradeSandbox: Record<string, GradeSandboxOverrides>;
  otherSchools: { id: string; schoolName: string; url: string; username: string }[];
}

/** Everything a user owns, decrypted — EXCEPT passwords (PowerSchool, other schools, Canopy login), API tokens and sessions. */
export async function getAccountDump(userId: string): Promise<AccountDump> {
  const settingRows = await query<RowDataPacket>(`SELECT \`key\`, value FROM settings WHERE user_id = ?`, [userId]);
  const settings: Record<string, string> = {};
  for (const r of settingRows) {
    const k = r.key as string;
    if (CREDENTIAL_SETTING_KEYS.has(k) || k === 'powerschoolUrl') continue;
    if (r.value != null) settings[k] = unseal(r.value as string, 'settings', 'value', userId);
  }
  const ps = await getPowerSchoolCredentials(userId);
  const [classes, homework, exams, tasks, disruptions, gradeHistory, archivedClasses, gradeSandbox, schools] = await Promise.all([
    getClasses(userId), getHomework(userId), getExams(userId), getTasks(userId), getDisruptions(userId),
    getGradeHistory(userId), getArchivedClasses(userId), getGradeSandboxes(userId), getSchoolAccounts(userId),
  ]);
  const syncLog = await getSyncLog(userId, { limit: 100_000 });
  return {
    settings,
    powerschool: ps.url || ps.username ? { url: ps.url, username: ps.username } : null,
    classes, homework, exams, tasks, disruptions, gradeHistory, archivedClasses, syncLog, gradeSandbox,
    otherSchools: schools.map((a) => ({ id: a.id, schoolName: a.schoolName, url: a.url, username: a.username })),
  };
}

export interface ImportSecrets {
  /** PowerSchool password for the primary login (not in the backup). */
  powerschoolPassword?: string;
  /** Passwords for additional schools, keyed by the school's id in the backup. */
  schoolPasswords?: Record<string, string>;
}

function toDate(iso: string | undefined): Date {
  const d = iso ? new Date(iso) : new Date();
  return Number.isNaN(d.getTime()) ? new Date() : d;
}

/**
 * ERASES everything the user owns (classes, homework, exams, tasks,
 * disruptions, grade history, archive, sync log, pretend grades, settings,
 * PowerSchool + other-school logins) and replaces it with `dump`, in ONE
 * transaction — if anything fails nothing changes. Keeps the account itself,
 * its sessions and API tokens. Every row gets a fresh id (and references are
 * remapped), so a backup taken from a different account can never collide
 * with rows that still exist.
 */
export async function replaceAccountData(userId: string, dump: AccountDump, secrets: ImportSecrets = {}): Promise<void> {
  await ensureReady();
  const sc = sealer('classes', userId);
  const sh = sealer('homework', userId);
  const se = sealer('exams', userId);
  const st = sealer('tasks', userId);
  const sd = sealer('disruptions', userId);
  const sg = sealer('grade_history', userId);
  const sa = sealer('archived_classes', userId);
  const sl = sealer('sync_log', userId);
  const sv = (v: string) => seal(v, 'settings', 'value', userId);
  const sx = sealer('school_accounts', userId);
  const connection = await getDb().getConnection();
  try {
    await connection.beginTransaction();
    for (const table of [
      'settings', 'disruptions', 'homework', 'exams', 'tasks', 'classes', 'school_accounts',
      'grade_history', 'archived_classes', 'grade_sandbox', 'sync_log', 'powerschool_sync_status',
    ]) {
      await connection.execute(`DELETE FROM \`${table}\` WHERE user_id = ?`, [userId]);
    }

    const classIds = new Map<string, string>();
    const hwIds = new Map<string, string>();
    for (const c of dump.classes) classIds.set(c.id, uuid());
    for (const h of dump.homework) hwIds.set(h.id, uuid());
    const mapClass = (id: string | undefined) => (id ? classIds.get(id) : undefined);

    for (const c of dump.classes) {
      await connection.execute(
        `INSERT INTO classes (id, user_id, name, teacher, room, color, period, start_time, end_time, days, day_times, semester, source, source_id, grade, grade_percent, category_weights, weight_source, is_ap, school_name, sort_order, target_percent)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          classIds.get(c.id)!, userId, sc('name', c.name), sc('teacher', c.teacher ?? ''), sc('room', c.room ?? ''), c.color ?? '', sc('period', c.period ?? 0),
          sc('start_time', c.startTime ?? ''), sc('end_time', c.endTime ?? ''), sc('days', JSON.stringify(c.days ?? [])),
          sc('day_times', c.dayTimes ? JSON.stringify(c.dayTimes) : null),
          sc('semester', c.semester ?? ''), c.source ?? null, sc('source_id', c.sourceId),
          sc('grade', c.grade), sc('grade_percent', c.gradePercent),
          sc('category_weights', c.categoryWeights ? JSON.stringify(c.categoryWeights) : null),
          c.weightSource ?? null, c.isAp ? 1 : 0, sc('school_name', c.schoolName), c.sortOrder ?? null, sc('target_percent', c.targetPercent),
        ],
      );
    }
    for (const h of dump.homework) {
      await connection.execute(
        `INSERT INTO homework (id, user_id, class_id, title, description, due_date, completed, stage_id, stages, due_timing, priority, source, source_id, score, category, flags, teacher_note, score_percent)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          hwIds.get(h.id)!, userId, mapClass(h.classId) ?? '', sh('title', h.title), sh('description', h.description ?? ''), sh('due_date', h.dueDate ?? ''),
          h.completed ? 1 : 0, h.stageId ?? null, sh('stages', h.stages?.length ? JSON.stringify(h.stages) : null),
          h.dueTiming ?? null, h.priority ?? 'medium', h.source ?? 'manual', sh('source_id', h.sourceId),
          sh('score', h.score), sh('category', h.category), sh('flags', h.flags), sh('teacher_note', h.teacherNote), sh('score_percent', h.scorePercent),
        ],
      );
    }
    for (const e of dump.exams) {
      await connection.execute(
        `INSERT INTO exams (id, user_id, class_id, title, date, start_time, end_time, location, notes, weight_percent)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [uuid(), userId, mapClass(e.classId) ?? '', se('title', e.title), se('date', e.date ?? ''), se('start_time', e.startTime ?? ''), se('end_time', e.endTime ?? ''), se('location', e.location ?? ''), se('notes', e.notes ?? ''), se('weight_percent', e.weightPercent)],
      );
    }
    for (const t of dump.tasks) {
      await connection.execute(
        `INSERT INTO tasks (id, user_id, title, description, due_date, completed, stage_id, stages, due_timing, priority, category, class_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          uuid(), userId, st('title', t.title), st('description', t.description ?? ''), st('due_date', t.dueDate ?? ''), t.completed ? 1 : 0, t.stageId ?? null,
          st('stages', t.stages?.length ? JSON.stringify(t.stages) : null), t.dueTiming ?? null, t.priority ?? 'medium',
          st('category', t.category || 'General'), mapClass(t.classId) ?? null,
        ],
      );
    }
    for (const d of dump.disruptions) {
      await connection.execute(
        `INSERT INTO disruptions (id, user_id, date, end_date, type, label, period_overrides, source_day_of_week)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [uuid(), userId, sd('date', d.date), sd('end_date', d.endDate || d.date), d.type, sd('label', d.label ?? ''), sd('period_overrides', JSON.stringify(d.periodOverrides ?? [])), sd('source_day_of_week', d.sourceDayOfWeek)],
      );
    }
    for (const g of dump.gradeHistory) {
      const classId = mapClass(g.classId);
      if (!classId) continue;
      await connection.execute(
        `INSERT INTO grade_history (id, user_id, class_id, grade_percent, letter, semester, captured_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [uuid(), userId, classId, sg('grade_percent', g.gradePercent), sg('letter', g.letter), sg('semester', g.semester ?? ''), toDate(g.capturedAt)],
      );
    }
    for (const a of dump.archivedClasses) {
      await connection.execute(
        `INSERT INTO archived_classes (id, user_id, name, teacher, period, grade, grade_percent, is_ap, school_year, archived_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [uuid(), userId, sa('name', a.name), sa('teacher', a.teacher ?? ''), sa('period', a.period ?? 0), sa('grade', a.grade), sa('grade_percent', a.gradePercent), a.isAp ? 1 : 0, sa('school_year', a.schoolYear ?? ''), toDate(a.archivedAt)],
      );
    }
    for (const e of dump.syncLog) {
      const entityId = e.entityType === 'class' ? (classIds.get(e.entityId) ?? e.entityId)
        : e.entityType === 'homework' ? (hwIds.get(e.entityId) ?? e.entityId) : e.entityId;
      await connection.execute(
        `INSERT INTO sync_log (id, user_id, sync_id, occurred_at, entity_type, entity_id, class_id, label, change_type, detail)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [uuid(), userId, e.syncId ?? '', toDate(e.occurredAt), e.entityType, entityId, mapClass(e.classId) ?? null, sl('label', e.label ?? ''), e.changeType, sl('detail', e.detail ?? '')],
      );
    }
    // Pretend grades: keys are an assignment's sourceId (unchanged) or, when it has none, its id (remapped).
    for (const [oldClassId, overrides] of Object.entries(dump.gradeSandbox)) {
      const classId = classIds.get(oldClassId);
      if (!classId || Object.keys(overrides).length === 0) continue;
      const remapped: GradeSandboxOverrides = {};
      for (const [k, v] of Object.entries(overrides)) remapped[hwIds.get(k) ?? k] = v;
      await connection.execute(
        `INSERT INTO grade_sandbox (user_id, class_id, overrides, updated_at) VALUES (?, ?, ?, ?)`,
        [userId, classId, seal(JSON.stringify(remapped), 'grade_sandbox', 'overrides', userId), Date.now()],
      );
    }

    const upsert = `INSERT INTO settings (user_id, \`key\`, value) VALUES (?, ?, ?)
                    ON DUPLICATE KEY UPDATE value = VALUES(value)`;
    for (const [k, v] of Object.entries(dump.settings)) {
      if (CREDENTIAL_SETTING_KEYS.has(k) || k === 'powerschoolUrl') continue;
      await connection.execute(upsert, [userId, k, sv(v)]);
    }
    if (dump.powerschool) {
      await connection.execute(upsert, [userId, 'powerschoolUrl', sv(dump.powerschool.url)]);
      await connection.execute(upsert, [userId, 'powerschoolUsername', sv(encryptField(dump.powerschool.username))]);
      // Without the password there is no usable login, so store none (sync stays unconfigured until it's re-entered).
      if (secrets.powerschoolPassword) {
        await connection.execute(upsert, [userId, 'powerschoolPassword', sv(encryptCredential(secrets.powerschoolPassword))]);
      }
    }
    for (const a of dump.otherSchools) {
      const pw = secrets.schoolPasswords?.[a.id];
      await connection.execute(
        `INSERT INTO school_accounts (id, user_id, school_name, url, username, password) VALUES (?, ?, ?, ?, ?, ?)`,
        [uuid(), userId, sx('school_name', a.schoolName), sx('url', a.url), sx('username', encryptField(a.username)), sx('password', pw ? encryptCredential(pw) : '')],
      );
    }
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

// ---- Grade history & sync log ----

export async function getGradeHistory(userId: string, classId?: string): Promise<GradeHistoryEntry[]> {
  const rows = classId
    ? await query<RowDataPacket>(
        `SELECT * FROM grade_history WHERE user_id = ? AND class_id = ? ORDER BY captured_at DESC`,
        [userId, classId],
      )
    : await query<RowDataPacket>(
        `SELECT * FROM grade_history WHERE user_id = ? ORDER BY captured_at DESC`,
        [userId],
      );
  return rows.map((r) => dbToGradeHistory(openRow('grade_history', r as Record<string, unknown>, userId)));
}

export async function addGradeHistoryEntry(
  userId: string,
  classId: string,
  gradePercent: number | undefined,
  letter: string | undefined,
  semester: string,
): Promise<void> {
  await ensureReady();
  await execute(
    `INSERT INTO grade_history (id, user_id, class_id, grade_percent, letter, semester)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [uuid(), userId, classId, seal(gradePercent, 'grade_history', 'grade_percent', userId), seal(letter, 'grade_history', 'letter', userId), seal(semester, 'grade_history', 'semester', userId)],
  );
}

export async function addGradeHistoryEntries(
  userId: string,
  entries: { classId: string; gradePercent: number | undefined; letter: string | undefined; semester: string }[],
): Promise<void> {
  if (entries.length === 0) return;
  const latest = await query<RowDataPacket>(
    `SELECT g.* FROM grade_history g
     JOIN (SELECT class_id, MAX(captured_at) AS at FROM grade_history WHERE user_id = ? GROUP BY class_id) m
       ON g.class_id = m.class_id AND g.captured_at = m.at
     WHERE g.user_id = ?`,
    [userId, userId],
  );
  const lastByClass = new Map(latest.map((r) => {
    const entry = dbToGradeHistory(openRow('grade_history', r as Record<string, unknown>, userId));
    return [entry.classId, entry];
  }));
  // Store changes only. The first snapshot of each school year is kept even if
  // the grade is the same, because the transcript groups by year.
  const thisYear = schoolYearOf(new Date());
  const rounded = (n: number | undefined) => (n === undefined ? undefined : Number(n.toFixed(4)));
  const changed = entries.filter((e) => {
    const last = lastByClass.get(e.classId);
    return !last
      || rounded(last.gradePercent) !== rounded(e.gradePercent)
      || (last.letter ?? '') !== (e.letter ?? '')
      || last.semester !== (e.semester ?? '')
      || schoolYearOf(last.capturedAt) !== thisYear;
  });
  if (changed.length === 0) return;
  const s = sealer('grade_history', userId);
  await runWrites(
    changed.map((e) => ({
      sql: `INSERT INTO grade_history (id, user_id, class_id, grade_percent, letter, semester) VALUES (?, ?, ?, ?, ?, ?)`,
      params: [uuid(), userId, e.classId, s('grade_percent', e.gradePercent), s('letter', e.letter), s('semester', e.semester)],
    })),
  );
}

export async function getSyncLog(
  userId: string,
  opts?: { classId?: string; limit?: number },
): Promise<SyncLogEntry[]> {
  const limit = opts?.limit ?? 200;
  const rows = opts?.classId
    ? await query<RowDataPacket>(
        `SELECT * FROM sync_log WHERE user_id = ? AND class_id = ? ORDER BY occurred_at DESC LIMIT ?`,
        [userId, opts.classId, limit],
      )
    : await query<RowDataPacket>(
        `SELECT * FROM sync_log WHERE user_id = ? ORDER BY occurred_at DESC LIMIT ?`,
        [userId, limit],
      );
  return rows.map((r) => dbToSyncLogEntry(openRow('sync_log', r as Record<string, unknown>, userId)));
}

export async function addSyncLogEntries(
  userId: string,
  entries: Omit<SyncLogEntry, 'id' | 'occurredAt'>[],
): Promise<void> {
  if (entries.length === 0) return;
  // Stamp occurred_at from the app clock rather than the column's DEFAULT
  // NOW(): NOW() uses the DB session timezone, which the driver then reads
  // back as server-local time, shifting the sync log's timestamps. A JS Date
  // round-trips through the driver as the same instant (as lastSyncAt does).
  const occurredAt = new Date();
  await ensureReady();
  const s = sealer('sync_log', userId);
  await runWrites(
    entries.map((e) => ({
      sql: `INSERT INTO sync_log (id, user_id, sync_id, entity_type, entity_id, class_id, label, change_type, detail, occurred_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      params: [uuid(), userId, e.syncId, e.entityType, e.entityId, e.classId ?? null, s('label', e.label), e.changeType, s('detail', e.detail), occurredAt],
    })),
  );
}

/**
 * Deletes sync_log entries older than `retentionDays` for a user.
 * Called after every successful sync to keep the log from growing indefinitely.
 */
export async function purgeSyncLog(userId: string, retentionDays = 90): Promise<void> {
  await query(
    `DELETE FROM sync_log WHERE user_id = ? AND occurred_at < DATE_SUB(NOW(), INTERVAL ? DAY)`,
    [userId, retentionDays],
  );
}

/**
 * Removes all `error` changeType entries from a user's sync_log.
 * Called after a successful sync so stale one-off glitch errors don't
 * permanently show as failures in the UI.
 */
export async function clearStaleSyncErrors(userId: string): Promise<void> {
  await query(
    `DELETE FROM sync_log WHERE user_id = ? AND change_type = 'error'`,
    [userId],
  );
}

// ---- PowerSchool sync status (background/scheduled sync progress) ----

export interface SyncStatusRow {
  syncId: string;
  status: 'idle' | 'running' | 'success' | 'error';
  startedAt?: string;
  finishedAt?: string;
  log: string[];
  result: Record<string, unknown> | null;
  error: string | null;
}

export async function getSyncStatus(userId: string): Promise<SyncStatusRow | null> {
  const rows = await query<RowDataPacket>(
    `SELECT * FROM powerschool_sync_status WHERE user_id = ?`,
    [userId],
  );
  if (rows.length === 0) return null;
  const row = openRow('powerschool_sync_status', rows[0] as Record<string, unknown>, userId);
  return {
    syncId: (row.sync_id as string) || '',
    status: (row.status as SyncStatusRow['status']) || 'idle',
    startedAt: row.started_at ? new Date(row.started_at as string).toISOString() : undefined,
    finishedAt: row.finished_at ? new Date(row.finished_at as string).toISOString() : undefined,
    log: parseJson<string[]>(row.log) ?? [],
    result: parseJson<Record<string, unknown>>(row.result) ?? null,
    error: (row.error as string) ?? null,
  };
}

const LOCK_STALE_MINUTES = 10; // generous vs. vercel.json's 280s maxDuration — covers a killed/stuck invocation

/**
 * Claims the per-user sync lock via a plain INSERT into a PK-uniqueness-
 * enforced table — race-safe on any real MySQL without depending on
 * conditional-upsert semantics. Returns true if the caller won the lock.
 */
export async function tryAcquireSyncLock(userId: string, syncId: string): Promise<boolean> {
  try {
    await execute(
      `INSERT INTO powerschool_sync_lock (user_id, sync_id) VALUES (?, ?)`,
      [userId, syncId],
    );
    return true;
  } catch {
    // PK conflict — someone already holds the lock. Reclaim if stale.
    // Age is measured on the database's clock, which also stamped acquired_at.
    await execute(
      `DELETE FROM powerschool_sync_lock WHERE user_id = ? AND acquired_at < NOW() - INTERVAL ? MINUTE`,
      [userId, LOCK_STALE_MINUTES],
    ).catch(() => {});
    try {
      await execute(
        `INSERT INTO powerschool_sync_lock (user_id, sync_id) VALUES (?, ?)`,
        [userId, syncId],
      );
      return true;
    } catch {
      return false;
    }
  }
}

/** Releases the sync lock, but only if this sync still holds it. */
export async function releaseSyncLock(userId: string, syncId: string): Promise<void> {
  await execute(`DELETE FROM powerschool_sync_lock WHERE user_id = ? AND sync_id = ?`, [userId, syncId]).catch(() => {});
}

// ISO strings ("...T10:00:00.000Z") are rejected by strict MySQL 8 for DATETIME
// columns (lenient servers accept them); convert to the plain UTC form.
function toSqlDateTime(iso?: string): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  return isNaN(d.getTime()) ? null : d.toISOString().slice(0, 19).replace('T', ' ');
}

/** Upsert this user's sync status row. Also acts as a simple per-user lock — check `status !== 'running'` before starting a new sync. */
// The scraper emits verbose debug lines that dump raw rows/headers from the
// student's PowerSchool pages. Useful while developing a parser, but they would
// otherwise be persisted in the database (and served to the browser) on every
// sync. Drop them, and mask any "key=value" credential-looking text, before storage.
const SYNC_LOG_DEBUG_LINE = /^\s*(bodyRow \(|headers:)|Matrix debug/;
function scrubSyncLog(lines: string[]): string[] {
  return lines
    .filter((l) => typeof l === 'string' && !SYNC_LOG_DEBUG_LINE.test(l))
    .map((l) => l.replace(/(password|passwd|pwd|token|secret)\s*[=:]\s*\S+/gi, '$1=[redacted]'));
}

export async function setSyncStatus(
  userId: string,
  data: Partial<SyncStatusRow> & { syncId: string; status: SyncStatusRow['status'] },
): Promise<void> {
  await ensureReady();
  const s = sealer('powerschool_sync_status', userId);
  await execute(
    `INSERT INTO powerschool_sync_status (user_id, sync_id, status, started_at, finished_at, log, result, error)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE
       sync_id = VALUES(sync_id), status = VALUES(status),
       started_at = VALUES(started_at), finished_at = VALUES(finished_at),
       log = VALUES(log), result = VALUES(result), error = VALUES(error)`,
    [
      userId, data.syncId, data.status,
      toSqlDateTime(data.startedAt), toSqlDateTime(data.finishedAt),
      s('log', data.log ? JSON.stringify(scrubSyncLog(data.log)) : null),
      s('result', data.result ? JSON.stringify(data.result) : null),
      s('error', data.error),
    ],
  );
}

// ---- Sync helpers (PowerSchool / Classroom imports) ----

const normalizeName = (s?: string | null) =>
  s ? s.replace(/ /g, ' ').replace(/[^a-z0-9]+/gi, ' ').trim().toLowerCase() : '';

/**
 * Upserts for archived_classes. The school year is taken from the class's most
 * recent grade snapshot (so a class last seen in June is filed under that
 * year even if the removal is noticed in August); falls back to today.
 */
async function buildArchiveWrites(
  classes: SchoolClass[],
  userId: string,
): Promise<Array<{ sql: string; params: unknown[] }>> {
  if (classes.length === 0) return [];
  await ensureReady();
  const s = sealer('archived_classes', userId);
  const { clause, params } = inClause(classes.map((c) => c.id));
  const rows = await query<RowDataPacket>(
    `SELECT class_id, MAX(captured_at) AS last_at FROM grade_history
     WHERE user_id = ? AND class_id ${clause} GROUP BY class_id`,
    [userId, ...params],
  );
  const lastAt = new Map(rows.map((r) => [r.class_id as string, r.last_at as Date | string]));
  return classes.map((c) => ({
    sql: `INSERT INTO archived_classes (id, user_id, name, teacher, period, grade, grade_percent, is_ap, school_year)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON DUPLICATE KEY UPDATE name = VALUES(name), teacher = VALUES(teacher), period = VALUES(period),
            grade = VALUES(grade), grade_percent = VALUES(grade_percent), is_ap = VALUES(is_ap),
            school_year = VALUES(school_year)`,
    params: [
      c.id, userId, s('name', c.name), s('teacher', c.teacher ?? ''), s('period', c.period ?? 0), s('grade', c.grade), s('grade_percent', c.gradePercent),
      c.isAp ? 1 : 0, s('school_year', schoolYearOf(lastAt.get(c.id) ?? new Date())),
    ],
  }));
}

export interface ArchivedClass {
  id: string;
  name: string;
  teacher: string;
  period: number;
  grade?: string;
  gradePercent?: number;
  isAp: boolean;
  schoolYear: string;
  archivedAt: string;
}

export async function getArchivedClasses(userId: string): Promise<ArchivedClass[]> {
  const rows = await query<RowDataPacket>(
    `SELECT * FROM archived_classes WHERE user_id = ?`,
    [userId],
  );
  return rows.map((row) => openRow('archived_classes', row as Record<string, unknown>, userId)).map((r) => ({
    id: r.id as string,
    name: r.name as string,
    teacher: (r.teacher as string) || '',
    period: Number(r.period) || 0,
    grade: (r.grade as string) || undefined,
    gradePercent: r.grade_percent != null ? Number(r.grade_percent) : undefined,
    isAp: !!r.is_ap,
    schoolYear: r.school_year as string,
    archivedAt: r.archived_at instanceof Date ? (r.archived_at as Date).toISOString() : String(r.archived_at),
  })).sort((a, b) => compareText(b.schoolYear, a.schoolYear) || a.period - b.period);
}

export interface SyncOptions {
  /** Name of the additional school being synced; omit for the primary login. */
  school?: string;
  /** Collect the writes here instead of running them, to commit them together with runWrites. */
  into?: Write[];
}

/** Whether a class with this school tag belongs to the sync described by `school`. */
function inSchool(tag: string | undefined, school: string | undefined): boolean {
  return school ? !!tag && compareText(tag, school) === 0 : !tag;
}

export async function syncClassesFromSource(
  source: 'powerschool' | 'classroom',
  incoming: SchoolClass[],
  userId: string,
  syncId: string = '',
  options: SyncOptions = {},
): Promise<{ added: number; updated: number; removed: number; idMap: Map<string, string>; logEntries: Omit<SyncLogEntry, 'id' | 'occurredAt'>[] }> {
  await ensureReady();
  const s = sealer('classes', userId);
  const logEntries: Omit<SyncLogEntry, 'id' | 'occurredAt'>[] = [];
  const writeQueries: Array<{ sql: string; params: unknown[] }> = [];

  const allRows = await query<RowDataPacket>(
    `SELECT * FROM classes WHERE user_id = ?`,
    [userId],
  );
  // Only this school's classes: one login's sync must never touch another's.
  const all = allRows
    .map((r) => dbToClass(openRow('classes', r as Record<string, unknown>, userId)))
    .filter((c) => inSchool(c.schoolName, options.school));

  const fromSource = all.filter((c) => c.source === source);
  const bySourceId = new Map<string, SchoolClass>();
  for (const c of fromSource) {
    if (c.sourceId && !bySourceId.has(c.sourceId)) bySourceId.set(c.sourceId, c);
  }

  const incomingSemesters = new Set(incoming.map((c) => c.semester).filter(Boolean));

  let added = 0;
  let updated = 0;
  const keptIds = new Set<string>();
  const idMap = new Map<string, string>();

  if (source === 'powerschool') {
    const manualMap = new Map<string, SchoolClass>();
    for (const c of all) {
      if (c.source === 'powerschool') continue;
      const key = `${normalizeName(c.name)}||${c.period || ''}`;
      if (!manualMap.has(key)) manualMap.set(key, c);
    }

    for (const cls of incoming) {
      let prior = cls.sourceId ? bySourceId.get(cls.sourceId) : undefined;
      if (prior && prior.semester && cls.semester && prior.semester !== cls.semester) prior = undefined;
      if (!prior) {
        const key = `${normalizeName(cls.name)}||${cls.period || ''}`;
        prior = manualMap.get(key);
      }

      if (prior) {
        const merged: SchoolClass = {
          ...prior,
          ...cls,
          id: prior.id,
          color: prior.color || cls.color,
          source,
          sourceId: cls.sourceId,
        };
        if (prior.days?.length) merged.days = prior.days;
        if (prior.startTime?.trim()) merged.startTime = prior.startTime;
        if (prior.endTime?.trim()) merged.endTime = prior.endTime;
        if (prior.dayTimes && Object.keys(prior.dayTimes).length > 0) merged.dayTimes = prior.dayTimes;
        if (prior.period && Number(prior.period) > 0) merged.period = prior.period;
        merged.isAp = resolveIsApOnSync(prior.isAp, merged.name);

        if (prior.weightSource === 'manual') {
          merged.categoryWeights = prior.categoryWeights;
          merged.weightSource = 'manual';
        } else if (cls.categoryWeights && Object.keys(cls.categoryWeights).length > 0) {
          merged.categoryWeights = cls.categoryWeights;
          merged.weightSource = cls.weightSource ?? 'scraped';
        } else {
          merged.categoryWeights = prior.categoryWeights;
          merged.weightSource = prior.weightSource;
        }

        if (syncId && prior.gradePercent !== undefined && cls.gradePercent !== undefined &&
            Math.abs((prior.gradePercent ?? 0) - (cls.gradePercent ?? 0)) >= 0.01) {
          logEntries.push({
            syncId, entityType: 'class', entityId: merged.id, classId: merged.id,
            label: merged.name, changeType: 'grade_changed',
            detail: `${prior.gradePercent?.toFixed(1)}% → ${cls.gradePercent?.toFixed(1)}%`,
          });
        }

        if (!unchanged(prior, merged, ['name', 'teacher', 'room', 'color', 'period', 'startTime', 'endTime', 'days', 'dayTimes', 'semester', 'source', 'sourceId', 'grade', 'gradePercent', 'categoryWeights', 'weightSource', 'isAp', 'absences', 'tardies'])) {
          writeQueries.push({
            sql: `UPDATE classes SET
                    name = ?, teacher = ?, room = ?, color = ?, period = ?,
                    start_time = ?, end_time = ?, days = ?, day_times = ?,
                    semester = ?, source = ?, source_id = ?, grade = ?,
                    grade_percent = ?, category_weights = ?, weight_source = ?, is_ap = ?, absences = ?, tardies = ?
                  WHERE id = ? AND user_id = ?`,
            params: [
              s('name', merged.name), s('teacher', merged.teacher), s('room', merged.room), merged.color, s('period', merged.period),
              s('start_time', merged.startTime), s('end_time', merged.endTime), s('days', JSON.stringify(merged.days)),
              s('day_times', merged.dayTimes ? JSON.stringify(merged.dayTimes) : null),
              s('semester', merged.semester), merged.source ?? null, s('source_id', merged.sourceId), s('grade', merged.grade),
              s('grade_percent', merged.gradePercent),
              s('category_weights', merged.categoryWeights ? JSON.stringify(merged.categoryWeights) : null),
              merged.weightSource ?? null, merged.isAp ?? false ? 1 : 0,
              s('absences', merged.absences), s('tardies', merged.tardies),
              merged.id, userId,
            ],
          });
        }
        idMap.set(cls.id, prior.id);
        keptIds.add(prior.id);
        updated++;
      } else {
        writeQueries.push({
          sql: `INSERT INTO classes (id, user_id, name, teacher, room, color, period, start_time, end_time, days, day_times, semester, source, source_id, grade, grade_percent, category_weights, weight_source, is_ap, school_name, absences, tardies)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          params: [
            cls.id, userId, s('name', cls.name), s('teacher', cls.teacher), s('room', cls.room), cls.color, s('period', cls.period),
            s('start_time', cls.startTime), s('end_time', cls.endTime), s('days', JSON.stringify(cls.days)),
            s('day_times', cls.dayTimes ? JSON.stringify(cls.dayTimes) : null),
            s('semester', cls.semester), source, s('source_id', cls.sourceId),
            s('grade', cls.grade), s('grade_percent', cls.gradePercent),
            s('category_weights', cls.categoryWeights ? JSON.stringify(cls.categoryWeights) : null),
            cls.weightSource ?? null, cls.isAp ?? detectApFromName(cls.name) ? 1 : 0, s('school_name', options.school),
            s('absences', cls.absences), s('tardies', cls.tardies),
          ],
        });
        idMap.set(cls.id, cls.id);
        keptIds.add(cls.id);
        if (syncId) {
          logEntries.push({
            syncId, entityType: 'class', entityId: cls.id, classId: cls.id,
            label: cls.name, changeType: 'added',
            detail: cls.grade ? `Grade: ${cls.grade}` : 'New class',
          });
        }
        added++;
      }
    }

    const deleteCandidates = fromSource.filter((c) => {
      if (keptIds.has(c.id)) return false;
      if (incomingSemesters.size === 0) return true;
      return incomingSemesters.has(c.semester);
    });
    const toDeleteIds = deleteCandidates.map((c) => c.id);
    if (syncId) {
      for (const c of deleteCandidates) {
        logEntries.push({
          syncId, entityType: 'class', entityId: c.id, classId: c.id,
          label: c.name, changeType: 'removed', detail: 'No longer in PowerSchool',
        });
      }
    }
    if (toDeleteIds.length > 0) {
      // Keep a snapshot of every class about to be removed (new school year,
      // dropped class) so it stays available under past years.
      writeQueries.push(...(await buildArchiveWrites(deleteCandidates, userId)));
      const { clause, params } = inClause(toDeleteIds);
      writeQueries.push({ sql: `DELETE FROM classes WHERE id ${clause} AND user_id = ?`, params: [...params, userId] });
    }
    if (options.into) options.into.push(...writeQueries);
    else await runWrites(writeQueries);
    return { added, updated, removed: toDeleteIds.length, idMap, logEntries };
  }

  // Classroom (and future sources)
  for (const cls of incoming) {
    if (!cls.sourceId) {
      writeQueries.push({
        sql: `INSERT INTO classes (id, user_id, name, teacher, room, color, period, start_time, end_time, days, day_times, semester, source, source_id, grade, grade_percent, category_weights, weight_source, is_ap)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        params: [
          cls.id, userId, s('name', cls.name), s('teacher', cls.teacher), s('room', cls.room), cls.color, s('period', cls.period),
          s('start_time', cls.startTime), s('end_time', cls.endTime), s('days', JSON.stringify(cls.days)),
          s('day_times', cls.dayTimes ? JSON.stringify(cls.dayTimes) : null),
          s('semester', cls.semester), source, null,
          s('grade', cls.grade), s('grade_percent', cls.gradePercent),
          s('category_weights', cls.categoryWeights ? JSON.stringify(cls.categoryWeights) : null),
          cls.weightSource ?? null, cls.isAp ?? detectApFromName(cls.name) ? 1 : 0,
        ],
      });
      idMap.set(cls.id, cls.id);
      added++;
      continue;
    }

    let prior = bySourceId.get(cls.sourceId);
    if (!prior) {
      const norm = normalizeName(cls.name);
      prior = all.find((c) => {
        if (c.source === source) return false;
        if ((c.period || 0) !== (cls.period || 0)) return false;
        return normalizeName(c.name) === norm;
      });
    }

    if (prior) {
      const merged: SchoolClass = {
        ...prior,
        ...cls,
        id: prior.id,
        color: prior.color || cls.color,
        source,
        sourceId: cls.sourceId,
      };
      if (prior.days?.length) merged.days = prior.days;
      if (prior.startTime?.trim()) merged.startTime = prior.startTime;
      if (prior.endTime?.trim()) merged.endTime = prior.endTime;
      if (prior.dayTimes && Object.keys(prior.dayTimes).length > 0) merged.dayTimes = prior.dayTimes;
      if (prior.period && Number(prior.period) > 0) merged.period = prior.period;
      merged.isAp = resolveIsApOnSync(prior.isAp, merged.name);

      writeQueries.push({
        sql: `UPDATE classes SET
                name = ?, teacher = ?, room = ?, color = ?, period = ?,
                start_time = ?, end_time = ?, days = ?, day_times = ?,
                semester = ?, source = ?, source_id = ?, grade = ?,
                grade_percent = ?, category_weights = ?, weight_source = ?, is_ap = ?
              WHERE id = ? AND user_id = ?`,
        params: [
          s('name', merged.name), s('teacher', merged.teacher), s('room', merged.room), merged.color, s('period', merged.period),
          s('start_time', merged.startTime), s('end_time', merged.endTime), s('days', JSON.stringify(merged.days)),
          s('day_times', merged.dayTimes ? JSON.stringify(merged.dayTimes) : null),
          s('semester', merged.semester), merged.source ?? null, s('source_id', merged.sourceId), s('grade', merged.grade),
          s('grade_percent', merged.gradePercent),
          s('category_weights', merged.categoryWeights ? JSON.stringify(merged.categoryWeights) : null),
          merged.weightSource ?? null, merged.isAp ?? false ? 1 : 0,
          merged.id, userId,
        ],
      });
      idMap.set(cls.id, prior.id);
      keptIds.add(prior.id);
      updated++;
    } else {
      writeQueries.push({
        sql: `INSERT INTO classes (id, user_id, name, teacher, room, color, period, start_time, end_time, days, day_times, semester, source, source_id, grade, grade_percent, category_weights, weight_source, is_ap)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        params: [
          cls.id, userId, s('name', cls.name), s('teacher', cls.teacher), s('room', cls.room), cls.color, s('period', cls.period),
          s('start_time', cls.startTime), s('end_time', cls.endTime), s('days', JSON.stringify(cls.days)),
          s('day_times', cls.dayTimes ? JSON.stringify(cls.dayTimes) : null),
          s('semester', cls.semester), source, s('source_id', cls.sourceId),
          s('grade', cls.grade), s('grade_percent', cls.gradePercent),
          s('category_weights', cls.categoryWeights ? JSON.stringify(cls.categoryWeights) : null),
          cls.weightSource ?? null, cls.isAp ?? detectApFromName(cls.name) ? 1 : 0,
        ],
      });
      idMap.set(cls.id, cls.id);
      added++;
    }
  }

  const toDelete = fromSource.filter((c) => !keptIds.has(c.id)).map((c) => c.id);
  if (toDelete.length > 0) {
    const { clause, params } = inClause(toDelete);
    writeQueries.push({ sql: `DELETE FROM classes WHERE id ${clause} AND user_id = ?`, params: [...params, userId] });
  }
  await runWrites(writeQueries);
  return { added, updated, removed: toDelete.length, idMap, logEntries };
}

export async function syncHomeworkFromSource(
  source: 'powerschool' | 'classroom',
  incoming: Homework[],
  userId: string,
  syncId: string = '',
  options: SyncOptions = {},
): Promise<{ added: number; updated: number; removed: number; logEntries: Omit<SyncLogEntry, 'id' | 'occurredAt'>[] }> {
  await ensureReady();
  const s = sealer('homework', userId);
  const logEntries: Omit<SyncLogEntry, 'id' | 'occurredAt'>[] = [];
  const writeQueries: Array<{ sql: string; params: unknown[] }> = [];

  const incomingClassIds = [...new Set(incoming.map((h) => h.classId))];
  let existingRows: RowDataPacket[];
  if (incomingClassIds.length > 0) {
    const { clause, params } = inClause(incomingClassIds);
    existingRows = await query<RowDataPacket>(
      `SELECT * FROM homework WHERE source = ? AND user_id = ? AND class_id ${clause}`,
      [source, userId, ...params],
    );
  } else {
    existingRows = await query<RowDataPacket>(
      `SELECT * FROM homework WHERE source = ? AND user_id = ?`,
      [source, userId],
    );
  }
  const classRows = await query<RowDataPacket>(`SELECT id, school_name FROM classes WHERE user_id = ?`, [userId]);
  const otherSchools = new Set(classRows
    .filter((r) => !inSchool(unseal((r.school_name as string) ?? '', 'classes', 'school_name', userId) || undefined, options.school))
    .map((r) => r.id as string));
  const existing = existingRows
    .filter((r) => !otherSchools.has(r.class_id as string))
    .map((r) => dbToHomework(openRow('homework', r as Record<string, unknown>, userId)));

  const bySourceId = new Map<string, Homework>();
  for (const hw of existing) {
    if (hw.sourceId && !bySourceId.has(hw.sourceId)) bySourceId.set(hw.sourceId, hw);
  }

  let added = 0;
  let updated = 0;
  const keptIds = new Set<string>();

  for (const hw of incoming) {
    if (!hw.sourceId) {
      writeQueries.push({
        sql: `INSERT INTO homework (id, user_id, class_id, title, description, due_date, completed, priority, source, source_id, score, category, flags, teacher_note, score_percent)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        params: [
          hw.id, userId, hw.classId, s('title', hw.title), s('description', hw.description), s('due_date', hw.dueDate),
          hw.completed ? 1 : 0, hw.priority, source, null,
          s('score', hw.score), s('category', hw.category), s('flags', hw.flags),
          s('teacher_note', hw.teacherNote), s('score_percent', hw.scorePercent),
        ],
      });
      added++;
      continue;
    }

    const prior = bySourceId.get(hw.sourceId);
    if (prior) {
      const merged: Homework = { ...prior, ...hw, id: prior.id, completed: prior.completed, priority: prior.priority, source };

      if (syncId) {
        if ((prior.scorePercent ?? null) !== (hw.scorePercent ?? null)) {
          logEntries.push({
            syncId, entityType: 'homework', entityId: merged.id, classId: merged.classId,
            label: merged.title, changeType: 'score_changed',
            detail: `${prior.scorePercent !== undefined ? prior.scorePercent + '%' : prior.score ?? '—'} → ${hw.scorePercent !== undefined ? hw.scorePercent + '%' : hw.score ?? '—'}`,
          });
        } else if ((prior.flags ?? '') !== (hw.flags ?? '')) {
          logEntries.push({
            syncId, entityType: 'homework', entityId: merged.id, classId: merged.classId,
            label: merged.title, changeType: 'flag_changed',
            detail: `${prior.flags || '(none)'} → ${hw.flags || '(none)'}`,
          });
        }
      }

      if (!unchanged(prior, merged, ['classId', 'title', 'description', 'dueDate', 'completed', 'priority', 'source', 'sourceId', 'score', 'category', 'flags', 'teacherNote', 'scorePercent'])) {
        writeQueries.push({
          sql: `UPDATE homework SET
                  class_id = ?, title = ?, description = ?, due_date = ?,
                  completed = ?, priority = ?,
                  source = ?, source_id = ?,
                  score = ?, category = ?, flags = ?, teacher_note = ?,
                  score_percent = ?
                WHERE id = ? AND user_id = ?`,
          params: [
            merged.classId, s('title', merged.title), s('description', merged.description), s('due_date', merged.dueDate),
            merged.completed ? 1 : 0, merged.priority,
            merged.source, s('source_id', merged.sourceId),
            s('score', merged.score), s('category', merged.category), s('flags', merged.flags),
            s('teacher_note', merged.teacherNote), s('score_percent', merged.scorePercent),
            merged.id, userId,
          ],
        });
      }
      keptIds.add(prior.id);
      updated++;
    } else {
      writeQueries.push({
        sql: `INSERT INTO homework (id, user_id, class_id, title, description, due_date, completed, priority, source, source_id, score, category, flags, teacher_note, score_percent)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        params: [
          hw.id, userId, hw.classId, s('title', hw.title), s('description', hw.description), s('due_date', hw.dueDate),
          hw.completed ? 1 : 0, hw.priority, source, s('source_id', hw.sourceId),
          s('score', hw.score), s('category', hw.category), s('flags', hw.flags),
          s('teacher_note', hw.teacherNote), s('score_percent', hw.scorePercent),
        ],
      });
      if (syncId) {
        logEntries.push({
          syncId, entityType: 'homework', entityId: hw.id, classId: hw.classId,
          label: hw.title, changeType: 'added',
          detail: hw.score ? `Score: ${hw.score}` : hw.dueDate,
        });
      }
      added++;
    }
  }

  const toDelete = existing.filter((hw) => !keptIds.has(hw.id)).map((hw) => hw.id);
  if (toDelete.length > 0) {
    const { clause, params } = inClause(toDelete);
    writeQueries.push({ sql: `DELETE FROM homework WHERE id ${clause} AND user_id = ?`, params: [...params, userId] });
  }
  if (options.into) options.into.push(...writeQueries);
  else await runWrites(writeQueries);
  return { added, updated, removed: toDelete.length, logEntries };
}
