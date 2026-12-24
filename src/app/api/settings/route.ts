import { NextRequest } from 'next/server';
import { getSettings, setSetting, setSettingsBatch, initializeDatabase } from '@/lib/db';
import { getSessionUserId } from '@/lib/auth';
import { versionedJson } from '@/lib/versionedJson';

const ALLOWED_KEYS = new Set([
  'schoolName', 'calendarToken',
  'lunchTimes', 'lathropMode', 'early_out_schedule',
  'themeMode', 'accentColor', 'lastSyncAt', 'timezone',
  'powerschoolAutoSync', 'notifyGrades', 'notifyMissing', 'notifyDue', 'notifyDueHour', 'notifyGradesAfter',
]);

const MAX_VALUE_LEN = 10_000;

function unauth() {
  return Response.json({ error: 'Unauthorized' }, { status: 401 });
}

function validateSetting(key: string, value: string): string | null {
  if (!ALLOWED_KEYS.has(key)) return `Key "${key}" is not allowed.`;
  if (typeof value === 'string' && value.length > MAX_VALUE_LEN) return `Value for "${key}" is too long.`;
  // Only keys whose accepted values are known and fixed are checked strictly;
  // the rest stay free-form so nothing the UI already sends gets rejected.
  if (key === 'notifyDueHour' || key === 'notifyGradesAfter') {
    const hour = /^([0-9]|1[0-9]|2[0-3])$/.test(value) || (key === 'notifyGradesAfter' && value === 'any');
    return hour ? null : `Value for "${key}" must be an hour from 0 to 23.`;
  }
  if ((key === 'lathropMode' || key.startsWith('notify')) && value !== 'true' && value !== 'false') return `Value for "${key}" must be true or false.`;
  if (key === 'themeMode' && !['light', 'dark', 'system'].includes(value)) return `Invalid theme mode.`;
  if (key === 'powerschoolAutoSync') {
    try {
      const parsed = JSON.parse(value);
      if (!parsed || typeof parsed !== 'object' || typeof parsed.enabled !== 'boolean') throw new Error();
    } catch {
      return `Value for "${key}" must be {"enabled": true|false}.`;
    }
  }
  return null;
}

export async function GET(request: Request) {
  try {
    const userId = await getSessionUserId(request);
    // Settings are non-sensitive per-user UI prefs (theme, accent, timezone).
    // ThemeRegistry reads them on the login screen before a session
    // exists, so respond with empty defaults rather than a 401 — this avoids a
    // spurious console error on every logged-out page load. Writes (POST/PUT)
    // still require an authenticated session.
    if (!userId) return Response.json({});
    return await versionedJson(request, userId, () => getSettings(userId));
  } catch {
    return Response.json({ error: 'Could not load data.' }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const userId = await getSessionUserId(request);
    if (!userId) return unauth();
    const body = await request.json();

    if (body.batch && typeof body.batch === 'object') {
      const normalized: [string, string][] = [];
      for (const [k, v] of Object.entries(body.batch)) {
        const strVal = typeof v === 'string' ? v : JSON.stringify(v);
        const err = validateSetting(k, strVal);
        if (err) return Response.json({ error: err }, { status: 400 });
        normalized.push([k, strVal]);
      }
      await setSettingsBatch(normalized, userId);
      return Response.json({ success: true });
    }

    const { key, value } = body;
    if (!key) return Response.json({ error: 'Missing key' }, { status: 400 });
    const strVal = typeof value === 'string' ? value : JSON.stringify(value);
    const err = validateSetting(key, strVal);
    if (err) return Response.json({ error: err }, { status: 400 });
    await setSetting(key, strVal, userId);
    return Response.json({ success: true });
  } catch {
    return Response.json({ error: 'Failed to save setting.' }, { status: 500 });
  }
}

export async function PUT(request: Request) {
  try {
    const userId = await getSessionUserId(request);
    if (!userId) return unauth();
    const { action } = await request.json();
    if (action === 'initialize') {
      await initializeDatabase();
      return Response.json({ success: true });
    }
    return Response.json({ error: 'Unknown action' }, { status: 400 });
  } catch {
    return Response.json({ error: 'Internal server error' }, { status: 500 });
  }
}
