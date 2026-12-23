import { NextRequest } from 'next/server';
import { getClasses, getHomework, getExams, getTasks, getDisruptions, getSettings } from '@/lib/db';
import { getSessionUserId } from '@/lib/auth';
import { effectiveDisruptions } from '@/lib/effectiveDisruptions';
import { versionTag, LIST_TABLES } from '@/lib/versionedJson';

/**
 * Everything the dashboard and schedule need on first load, with one session
 * lookup. Each entry is keyed by the endpoint it stands in for and carries that
 * endpoint's ETag, so later polls of it can answer 304.
 */
export async function GET(request: NextRequest) {
  try {
    const userId = await getSessionUserId(request);
    if (!userId) return Response.json({ error: 'Unauthorized' }, { status: 401 });
    // Tags first, as in versionedJson: never newer than the data they label.
    const urls = ['/api/classes', '/api/homework', '/api/exams', '/api/tasks', '/api/disruptions', '/api/settings'] as const;
    const tags = await Promise.all(urls.map((url) => versionTag(userId, url, LIST_TABLES[url])));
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
      urls.map((url, i) => [url, { data: bundle[url], etag: tags[i] }]),
    ));
  } catch {
    console.error('GET /api/bootstrap failed');
    return Response.json({ error: 'Could not load data.' }, { status: 500 });
  }
}
