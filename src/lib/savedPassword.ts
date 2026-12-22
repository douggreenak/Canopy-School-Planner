import { checkPowerSchoolUrl } from '@/lib/safeUrl';

/**
 * Whether a request that sent no password may use the saved one. Only for the
 * portal and username it was saved with: otherwise a borrowed session could
 * point the sync at any site and have the server type the password into it.
 */
export function savedPasswordApplies(
  saved: { url: string; username: string },
  url: string,
  username: string,
): boolean {
  const a = checkPowerSchoolUrl(saved.url);
  const b = checkPowerSchoolUrl(url);
  return a.ok && b.ok && a.origin === b.origin && saved.username.trim() === username.trim();
}

export const REENTER_PASSWORD = 'Enter your PowerSchool password again to use a different URL or username.';
