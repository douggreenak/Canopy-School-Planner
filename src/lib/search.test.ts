import { describe, it, expect } from 'vitest';
import { searchItems } from './search';
import type { SchoolClass, Homework, Task, Exam } from '@/types';

const data = {
  classes: [{ id: 'b', name: 'Biology', teacher: 'Pat Smith', room: '12', source: 'powerschool' }] as SchoolClass[],
  homework: [{ id: 'h', classId: 'b', title: 'Cell lab', source: 'powerschool', score: '9/10', dueDate: '2026-09-10' }] as Homework[],
  tasks: [{ id: 't', title: 'Label cell diagram', description: '', dueDate: '', completed: false, category: 'General' }] as Task[],
  exams: [{ id: 'e', classId: 'b', title: 'Unit 1', date: '2999-01-01', notes: 'cells', location: '' }] as Exam[],
};
const titles = (q: string) => searchItems(q, data).map((r) => r.title);

describe('searchItems', () => {
  it('finds every kind of thing, open items before finished ones', () => {
    expect(titles('cell')).toEqual(['Label cell diagram', 'Unit 1', 'Cell lab']);
    expect(titles('smith')).toEqual(['Biology']);
  });

  it('needs every word, across the title and class name', () => {
    expect(titles('biology lab')).toEqual(['Cell lab']);
    expect(titles('biology zebra')).toEqual([]);
    expect(titles('   ')).toEqual([]);
  });

  it('links a synced assignment to its class, filtered to it', () => {
    expect(searchItems('cell lab', data).find((r) => r.kind === 'Assignment')?.href).toBe('/grades/b?q=Cell%20lab');
  });
});
