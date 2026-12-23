import type { SchoolClass } from '@/types';

type Times = Record<number, { startTime: string; endTime: string }>;

const DEFAULT_LUNCH_TIMES: Times = {
  1: { startTime: '10:26', endTime: '10:57' },
  2: { startTime: '10:50', endTime: '11:20' },
  3: { startTime: '10:50', endTime: '11:20' },
  4: { startTime: '10:50', endTime: '11:20' },
  5: { startTime: '10:26', endTime: '10:57' },
};

/** The classes plus a Lunch block, using the saved `lunchTimes` setting where there is one. */
export function withLunch(classes: SchoolClass[], saved: unknown): SchoolClass[] {
  if (classes.some((c) => c.id === '__lunch__')) return classes;
  let custom: Times = {};
  try {
    custom = (typeof saved === 'string' ? JSON.parse(saved) : saved) || {};
  } catch {
    // An unreadable setting falls back to the defaults.
  }
  const dt: Times = { ...DEFAULT_LUNCH_TIMES, ...custom };
  return [...classes, {
    id: '__lunch__',
    name: 'Lunch',
    teacher: '',
    room: '',
    color: '#9E9E9E',
    period: 0,
    startTime: dt[1]?.startTime || '10:26',
    endTime: dt[1]?.endTime || '10:57',
    days: [1, 2, 3, 4, 5],
    semester: '',
    dayTimes: dt,
  }];
}
