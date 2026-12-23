import { NextRequest } from 'next/server';
import { getArchivedClasses } from '@/lib/db';
import { getSessionUserId } from '@/lib/auth';
import { versionedJson } from '@/lib/versionedJson';

// Past-year classes (snapshotted when PowerSchool drops them at a school-year
// rollover). Read-only.
export async function GET(request: NextRequest) {
  try {
    const userId = await getSessionUserId(request);
    if (!userId) return Response.json({ error: 'Unauthorized' }, { status: 401 });
    return await versionedJson(request, userId, () => getArchivedClasses(userId));
  } catch {
    console.error('GET /api/archive failed');
    return Response.json({ error: 'Could not load data.' }, { status: 500 });
  }
}
