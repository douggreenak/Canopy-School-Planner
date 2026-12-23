import { createHash } from 'crypto';

/**
 * JSON response tagged with a hash of its body, so a client that already has
 * this exact data (the 60-second poll, mostly) gets an empty 304 instead.
 */
export function jsonWithEtag(request: Request, data: unknown): Response {
  const body = JSON.stringify(data);
  const etag = `"${createHash('sha256').update(body).digest('base64url')}"`;
  // A proxy that compresses the response may hand the tag back marked weak.
  if (request.headers.get('if-none-match')?.replace(/^W\//, '') === etag) {
    return new Response(null, { status: 304, headers: { ETag: etag } });
  }
  return new Response(body, { headers: { 'Content-Type': 'application/json', ETag: etag } });
}
