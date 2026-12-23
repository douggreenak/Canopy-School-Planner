import { getClasses } from '@/lib/db';
import { applyLathropEarlyOuts } from '@/lib/schedule';
import type { AppSettings, SchoolClass, ScheduleDisruption } from '@/types';

/** Disruptions as the app shows them: in Lathrop Mode, early-outs use the official schedule. */
export async function effectiveDisruptions(
  userId: string,
  disruptions: ScheduleDisruption[],
  settings: Partial<AppSettings>,
  classes?: SchoolClass[],
): Promise<ScheduleDisruption[]> {
  const lathrop = String((settings as Record<string, unknown>).lathropMode) === 'true';
  return lathrop && disruptions.some((d) => d.type === 'early_out')
    ? applyLathropEarlyOuts(disruptions, classes ?? await getClasses(userId))
    : disruptions;
}
