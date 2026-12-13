// ============================================================
// Encryption of student data at rest.
//
// Every value that says something about a student is stored as
//   cnp1:<key id>:base64( iv[12] | authTag[16] | ciphertext )
// using AES-256-GCM with a key derived from DATA_ENCRYPTION_KEY. That
// secret is deliberately separate from DATABASE_URL: someone holding the
// database (or a dump of it) cannot read the data without it.
//
// The table, column and owner id are bound into each value as additional
// authenticated data, so a ciphertext copied to another row or column fails
// to decrypt instead of being served.
//
// Modes:
//   off      no DATA_ENCRYPTION_KEY — values are stored as they are
//   on       key set — values are encrypted
//   decrypt  key set and DATA_ENCRYPTION_MODE=decrypt — converts everything
//            back to plain text (needed before rolling back to old code)
//
// LOSING DATA_ENCRYPTION_KEY LOSES THE DATA. There is no recovery path.
// ============================================================
import crypto from 'crypto';

export type DataMode = 'off' | 'on' | 'decrypt';

const MIN_KEY_LENGTH = 32;
const IV_LENGTH = 12;
const TAG_LENGTH = 16;
const CIPHER_RE = /^cnp1:([0-9a-f]{8}):([A-Za-z0-9+/]+={0,2})$/;

/** The key is missing, wrong or unusable. Never swallow this: treating an
 *  unreadable value as empty would let it be saved back over the real one. */
export class DataKeyError extends Error {
  code = 'CANOPY_DATA_KEY';
}

interface Keys { secret: string; enc: Buffer; index: Buffer; id: string }
let cached: Keys | null = null;

function keys(): Keys | null {
  const secret = process.env.DATA_ENCRYPTION_KEY;
  if (!secret) return null;
  if (cached?.secret === secret) return cached;
  if (secret.length < MIN_KEY_LENGTH) {
    throw new DataKeyError(`DATA_ENCRYPTION_KEY must be at least ${MIN_KEY_LENGTH} characters (try: openssl rand -base64 32).`);
  }
  const derive = (info: string) => Buffer.from(crypto.hkdfSync('sha256', secret, 'canopy', info, 32));
  cached = { secret, enc: derive('field'), index: derive('index'), id: derive('key-id').toString('hex').slice(0, 8) };
  return cached;
}

export function dataMode(): DataMode {
  if (!keys()) return 'off';
  return process.env.DATA_ENCRYPTION_MODE === 'decrypt' ? 'decrypt' : 'on';
}

/** LIKE pattern matching values encrypted with the current key. */
export function cipherPrefixPattern(): string {
  const k = keys();
  if (!k) throw new DataKeyError('DATA_ENCRYPTION_KEY is not set.');
  return `cnp1:${k.id}:%`;
}

export function looksEncrypted(value: unknown): value is string {
  return typeof value === 'string' && CIPHER_RE.test(value);
}

/** Encrypt regardless of mode (the converter and the key check use this). */
export function encryptValue(plaintext: string, context: string): string {
  const k = keys();
  if (!k) throw new DataKeyError('DATA_ENCRYPTION_KEY is not set.');
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv('aes-256-gcm', k.enc, iv);
  cipher.setAAD(Buffer.from(context, 'utf8'));
  const body = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return `cnp1:${k.id}:${Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64')}`;
}

export function decryptValue(stored: string, context: string): string {
  const m = CIPHER_RE.exec(stored);
  if (!m) throw new DataKeyError('Value is not in the encrypted format.');
  const k = keys();
  if (!k) throw new DataKeyError('This database is encrypted but DATA_ENCRYPTION_KEY is not set.');
  if (m[1] !== k.id) throw new DataKeyError('DATA_ENCRYPTION_KEY does not match the key this data was encrypted with.');
  const packed = Buffer.from(m[2], 'base64');
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', k.enc, packed.subarray(0, IV_LENGTH));
    decipher.setAAD(Buffer.from(context, 'utf8'));
    decipher.setAuthTag(packed.subarray(IV_LENGTH, IV_LENGTH + TAG_LENGTH));
    return Buffer.concat([decipher.update(packed.subarray(IV_LENGTH + TAG_LENGTH)), decipher.final()]).toString('utf8');
  } catch {
    throw new DataKeyError(`Could not decrypt a stored value (${context.split(':')[0]}) — it is damaged or was moved.`);
  }
}

export function fieldContext(table: string, column: string, userId: string): string {
  return `${table}.${column}:${userId}`;
}

/** Value to write. NULL and '' stay as they are so queries can still test for "not set". */
export function seal(value: unknown, table: string, column: string, userId: string): string | number | null {
  if (value === null || value === undefined) return null;
  if (value === '' || dataMode() !== 'on') return value as string | number;
  return encryptValue(String(value), fieldContext(table, column, userId));
}

/** Value read back. Plain text written before encryption passes through. */
export function unseal<T>(value: T, table: string, column: string, userId: string): T {
  if (!looksEncrypted(value)) return value;
  return decryptValue(value, fieldContext(table, column, userId)) as T;
}

/** Deterministic lookup token for a username, so sign-in works without storing the name. */
export function usernameToken(username: string): string {
  const k = keys();
  if (!k) throw new DataKeyError('DATA_ENCRYPTION_KEY is not set.');
  return 'h:' + crypto.createHmac('sha256', k.index).update(username.toLowerCase()).digest('hex');
}
