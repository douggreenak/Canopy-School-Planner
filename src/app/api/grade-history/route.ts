import { NextRequest } from 'next/server';
import { getGradeHistory } from '@/lib/db';
import { getSessionUserId } from '@/lib/auth';
import { jsonWithEtag } from '@/lib/jsonWithEtag';

export async function GET(request: NextRequest) {
  try {
    const userId = await getSessionUserId(request);
    if (!userId) return Response.json({ error: 'Unauthorized' }, { status: 401 });
    const classId = request.nextUrl.searchParams.get('classId') ?? undefined;
    const entries = await getGradeHistory(userId, classId);
    return jsonWithEtag(request, entries);
  } catch {
    console.error('GET /api/grade-history failed');
    return Response.json({ error: 'Could not load data.' }, { status: 500 });
  }
}
