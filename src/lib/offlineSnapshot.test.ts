import { describe, it, expect } from 'vitest';
import { buildOfflineSnapshot, OFFLINE_DAYS } from './offlineSnapshot';
import type { SchoolClass, ScheduleDisruption, Task, Homework } from '@/types';

const math = { id: 'm', name: 'Math', room: '12', color: '#000', period: 1, startTime: '08:00', endTime: '09:00', days: [1, 2, 3, 4, 5] } as SchoolClass;
const task = (title: string, dueDate: string, completed = false) => ({ id: title, title, dueDate, completed, classId: 'm' }) as Task;

describe('buildOfflineSnapshot', () => {
  const monday = new Date(2026, 8, 7, 7, 0);
  const holiday = { id: 'd', date: '2026-09-08', type: 'no_school', label: 'Holiday', periodOverrides: [] } as ScheduleDisruption;
  const snap = buildOfflineSnapshot({
    classes: [math],
    disruptions: [holiday],
    homework: [{ ...task('synced', '2026-09-07'), source: 'powerschool' } as unknown as Homework],
    tasks: [task('later', ''), task('done', '2026-09-07', true), task('soon', '2026-09-09')],
    settings: {},
  }, monday);

  it('saves each coming day with its classes and lunch, respecting days off', () => {
    expect(Object.keys(snap.days)).toHaveLength(OFFLINE_DAYS);
    expect(snap.days['2026-09-07'].classes.map((c) => c.name)).toEqual(['Math', 'Lunch']);
    expect(snap.days['2026-09-08']).toEqual({ label: 'Holiday', classes: [] });
  });

  it('keeps only open to-dos the student added, soonest first', () => {
    expect(snap.items).toEqual([
      { title: 'soon', due: '2026-09-09', className: 'Math' },
      { title: 'later', due: '', className: 'Math' },
    ]);
  });
});
