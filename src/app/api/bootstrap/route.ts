import { NextRequest } from 'next/server';
import { getClasses, getHomework, getExams, getTasks, getDisruptions, getSettings } from '@/lib/db';
import { getSessionUserId } from '@/lib/auth';
import { effectiveDisruptions } from '@/lib/effectiveDisruptions';
import { etagOf } from '@/lib/jsonWithEtag';

/**
 * Everything the dashboard and schedule need on first load, with one session
 * lookup. Each entry is keyed by the endpoint it stands in for and carries that
 * endpoint's ETag, so later polls of it can answer 304.
 */
export async function GET(request: NextRequest) {
  try {
    const userId = await getSessionUserId(request);
    if (!userId) return Response.json({ error: 'Unauthorized' }, { status: 401 });
    const [classes, homework, exams, tasks, disruptions, settings] = await Promise.all([
      getClasses(userId), getHomework(userId), getExams(userId), getTasks(userId), getDisruptions(userId), getSettings(userId),
    ]);
    const bundle = {
      '/api/classes': classes,
      '/api/homework': homework,
      '/api/exams': exams,
      '/api/tasks': tasks,
      '/api/disruptions': await effectiveDisruptions(userId, disruptions, settings, classes),
      '/api/settings': settings,
    };
    return Response.json(Object.fromEntries(
      Object.entries(bundle).map(([url, data]) => [url, { data, etag: etagOf(data) }]),
    ));
  } catch {
    console.error('GET /api/bootstrap failed');
    return Response.json({ error: 'Could not load data.' }, { status: 500 });
  }
}
