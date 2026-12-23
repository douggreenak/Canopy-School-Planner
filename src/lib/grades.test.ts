import { describe, it, expect } from 'vitest';
import dayjs from 'dayjs';
import { gradeVelocity } from './grades';

const at = (daysAgo: number, gradePercent: number) => ({
  id: `g${daysAgo}`, classId: 'c', gradePercent, semester: 'S1',
  capturedAt: dayjs().subtract(daysAgo, 'day').toISOString(),
});

describe('gradeVelocity', () => {
  it('compares the current grade with the grade 5 days ago', () => {
    expect(gradeVelocity([at(30, 80), at(1, 85)])).toBeCloseTo(5);
  });
  it('is quiet when the last change is older than 5 days', () => {
    expect(gradeVelocity([at(30, 80), at(20, 85)])).toBeNull();
  });
  it('is quiet with no history that old, or none at all', () => {
    expect(gradeVelocity([at(2, 80), at(1, 85)])).toBeNull();
    expect(gradeVelocity([])).toBeNull();
  });
});
