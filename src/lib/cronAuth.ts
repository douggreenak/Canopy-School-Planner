import { createHash, timingSafeEqual } from 'crypto';

/** True for Vercel Cron's `Authorization: Bearer $CRON_SECRET`. Fails closed when the secret is unset. */
export function isCronRequest(request: Request): boolean {
  if (!process.env.CRON_SECRET) return false;
  // Compare hashes so differing lengths don't leak through timing.
  const hash = (s: string) => createHash('sha256').update(s).digest();
  return timingSafeEqual(hash(request.headers.get('authorization') ?? ''), hash(`Bearer ${process.env.CRON_SECRET}`));
}
