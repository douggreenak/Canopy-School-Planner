import dayjs from 'dayjs';
import { buildDaySchedule } from '@/lib/calendar';
import { withLunch } from '@/lib/lunch';
import type { SchoolClass, ScheduleDisruption, Homework, Task, AppSettings } from '@/types';

/** localStorage key read by public/offline.js. */
export const OFFLINE_KEY = 'canopy-offline';
/** How far ahead the saved schedule reaches. */
export const OFFLINE_DAYS = 14;

export interface OfflineSnapshot {
  savedAt: number;
  days: Record<string, { label?: string; classes: { name: string; room: string; color: string; start: string; end: string }[] }>;
  items: { title: string; due: string; className: string }[];
}

export interface OfflineData {
  classes: SchoolClass[];
  disruptions: ScheduleDisruption[];
  homework: Homework[];
  tasks: Task[];
  settings: Partial<AppSettings>;
}

/** Today's (and the next days') classes and open to-dos, worked out while online. */
export function buildOfflineSnapshot(data: OfflineData, now: Date = new Date()): OfflineSnapshot {
  const classes = withLunch(data.classes, (data.settings as Record<string, unknown>).lunchTimes);
  const days: OfflineSnapshot['days'] = {};
  for (let i = 0; i < OFFLINE_DAYS; i++) {
    const date = dayjs(now).add(i, 'day').format('YYYY-MM-DD');
    const schedule = buildDaySchedule(date, classes, data.disruptions);
    days[date] = {
      label: schedule.disruption?.label || undefined,
      classes: schedule.classes
        .filter((e) => !e.cancelled)
        .map((e) => ({ name: e.classInfo.name, room: e.classInfo.room, color: e.classInfo.color, start: e.startTime, end: e.endTime }))
        .sort((a, b) => a.start.localeCompare(b.start)),
    };
  }
  const names = new Map(data.classes.map((c) => [c.id, c.name]));
  // Synced assignments stay out, as on the dashboard: these are the student's own to-dos.
  const items = [...data.homework.filter((h) => h.source === 'manual'), ...data.tasks]
    .filter((item) => !item.completed)
    .map((item) => ({ title: item.title, due: item.dueDate || '', className: names.get(item.classId ?? '') ?? '' }))
    .sort((a, b) => (a.due || '9999').localeCompare(b.due || '9999'));
  return { savedAt: now.getTime(), days, items };
}
