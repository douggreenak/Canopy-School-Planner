// Pretend ("what if I'd scored…") grades for the Grade Sandbox on a class's
// grade page. Purely the user's own scratch data — it never touches the real
// assignments or PowerSchool.
import { NextRequest } from 'next/server';
import { getGradeSandboxes, setGradeSandbox } from '@/lib/db';
import { getSessionUserId } from '@/lib/auth';
import { ensureApiDb } from '@/lib/apiAuth';
import { versionedJson } from '@/lib/versionedJson';

const MAX_ENTRIES = 2000;

function unauth() {
  return Response.json({ error: 'Unauthorized' }, { status: 401 });
}

/** Keeps only { string key: finite percent 0–200 }, or null if the shape is wrong. */
function cleanOverrides(v: unknown): Record<string, number> | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const entries = Object.entries(v as Record<string, unknown>);
  if (entries.length > MAX_ENTRIES) return null;
  const out: Record<string, number> = {};
  for (const [k, n] of entries) {
    if (!k || k.length > 191 || typeof n !== 'number' || !Number.isFinite(n) || n < 0 || n > 200) return null;
    out[k] = Math.round(n * 100) / 100;
  }
  return out;
}

export async function GET(request: NextRequest) {
  try {
    await ensureApiDb();
    const userId = await getSessionUserId(request);
    if (!userId) return unauth();
    return await versionedJson(request, userId, () => getGradeSandboxes(userId));
  } catch {
    console.error('GET /api/grade-sandbox failed');
    return Response.json({ error: 'Could not load data.' }, { status: 500 });
  }
}

/** Replace a class's pretend grades: { classId, overrides: { key: percent } }. An empty object clears them. */
export async function PUT(request: NextRequest) {
  try {
    await ensureApiDb();
    const userId = await getSessionUserId(request);
    if (!userId) return unauth();
    const body = await request.json();
    const classId = typeof body?.classId === 'string' ? body.classId : '';
    const overrides = cleanOverrides(body?.overrides);
    if (!classId || !overrides) return Response.json({ error: 'Send a classId and overrides like { "<assignment id>": 85 } (percent 0–200).' }, { status: 400 });
    if (!(await setGradeSandbox(userId, classId, overrides))) return Response.json({ error: 'Class not found.' }, { status: 404 });
    return Response.json({ success: true });
  } catch {
    console.error('PUT /api/grade-sandbox failed');
    return Response.json({ error: 'Failed to save pretend grades.' }, { status: 500 });
  }
}

export async function DELETE(request: NextRequest) {
  try {
    await ensureApiDb();
    const userId = await getSessionUserId(request);
    if (!userId) return unauth();
    const classId = request.nextUrl.searchParams.get('classId');
    if (!classId) return Response.json({ error: 'Missing classId' }, { status: 400 });
    await setGradeSandbox(userId, classId, {});
    return Response.json({ success: true });
  } catch {
    console.error('DELETE /api/grade-sandbox failed');
    return Response.json({ error: 'Failed to reset pretend grades.' }, { status: 500 });
  }
}
