import { createHash } from 'crypto';
import { getDataVersion, type VersionedTable } from './db';

/**
 * ETag for a list, worked out from how many rows the user has and when one
 * last changed — so an unchanged list is answered without reading or
 * decrypting it. The build stamp retires old tags when the app is redeployed.
 */
export async function versionTag(userId: string, url: string, tables: readonly VersionedTable[]): Promise<string> {
  const version = await getDataVersion(userId, tables);
  const hash = createHash('sha256').update([process.env.CANOPY_BUILD ?? '', userId, url, version].join('\n'));
  return `"${hash.digest('base64url')}"`;
}

/** The tables each endpoint's answer is made from. Shared with /api/bootstrap. */
export const LIST_TABLES = {
  '/api/classes': ['classes'],
  '/api/homework': ['homework'],
  '/api/exams': ['exams'],
  '/api/tasks': ['tasks'],
  // Lathrop early-outs are worked out from the settings and classes.
  '/api/disruptions': ['disruptions', 'settings', 'classes'],
  '/api/settings': ['settings'],
  '/api/grade-history': ['grade_history'],
  '/api/sync-log': ['sync_log'],
  '/api/archive': ['archived_classes'],
  '/api/grade-sandbox': ['grade_sandbox'],
} as const satisfies Record<string, readonly VersionedTable[]>;

/** JSON for a list endpoint; an empty 304 when the client's copy is current. */
export async function versionedJson(request: Request, userId: string, load: () => Promise<unknown>): Promise<Response> {
  const { pathname, search } = new URL(request.url);
  // The tag is taken BEFORE reading: a write in between only costs one extra fetch.
  const etag = await versionTag(userId, pathname + search, LIST_TABLES[pathname as keyof typeof LIST_TABLES]);
  // A proxy that compresses the response may hand the tag back marked weak.
  if (request.headers.get('if-none-match')?.replace(/^W\//, '') === etag) {
    return new Response(null, { status: 304, headers: { ETag: etag } });
  }
  return Response.json(await load(), { headers: { ETag: etag } });
}
