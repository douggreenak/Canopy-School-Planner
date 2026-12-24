import { describe, it, expect } from 'vitest';
import { attendanceText } from './attendance';

describe('attendanceText', () => {
  it('words the counts and says nothing when there are none to show', () => {
    expect(attendanceText({ absences: 2, tardies: 1 })).toBe('2 absences · 1 tardy');
    expect(attendanceText({ absences: 0 })).toBe('0 absences');
    expect(attendanceText({})).toBeNull();
  });
});
