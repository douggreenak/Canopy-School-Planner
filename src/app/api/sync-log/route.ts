import { NextRequest } from 'next/server';
import { getSyncLog } from '@/lib/db';
import { getSessionUserId } from '@/lib/auth';
import { versionedJson } from '@/lib/versionedJson';

export async function GET(request: NextRequest) {
  try {
    const userId = await getSessionUserId(request);
    if (!userId) return Response.json({ error: 'Unauthorized' }, { status: 401 });
    const classId = request.nextUrl.searchParams.get('classId') ?? undefined;
    const asked = parseInt(request.nextUrl.searchParams.get('limit') ?? '', 10);
    const limit = asked > 0 ? Math.min(asked, 1000) : 200;
    return await versionedJson(request, userId, () => getSyncLog(userId, { classId, limit }));
  } catch {
    console.error('GET /api/sync-log failed');
    return Response.json({ error: 'Could not load data.' }, { status: 500 });
  }
}
