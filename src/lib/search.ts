import dayjs from 'dayjs';
import type { SchoolClass, Homework, Task, Exam } from '@/types';

export interface SearchResult {
  kind: 'Class' | 'Assignment' | 'Task' | 'Exam';
  id: string;
  title: string;
  detail: string;
  href: string;
  done: boolean;
}

export const MAX_RESULTS = 30;

const day = (iso: string) => (iso && dayjs(iso).isValid() ? dayjs(iso).format('MMM D, YYYY') : '');
const join = (...parts: (string | undefined)[]) => parts.filter(Boolean).join(' · ');

/** Everything matching all the words typed, open items first. */
export function searchItems(
  query: string,
  data: { classes: SchoolClass[]; homework: Homework[]; tasks: Task[]; exams: Exam[] },
): SearchResult[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const names = new Map(data.classes.map((c) => [c.id, c.name]));
  const matches = (...fields: (string | undefined)[]) => {
    const text = fields.filter(Boolean).join(' ').toLowerCase();
    return words.every((w) => text.includes(w));
  };

  const results: (SearchResult & { rank: number })[] = [];
  const add = (r: SearchResult) => {
    // A title that starts with what was typed beats a match buried elsewhere.
    const starts = r.title.toLowerCase().startsWith(words[0]) ? 0 : 1;
    results.push({ ...r, rank: (r.done ? 4 : 0) + (r.kind === 'Class' ? 0 : 2) + starts });
  };

  for (const c of data.classes) {
    if (matches(c.name, c.teacher, c.room)) {
      add({ kind: 'Class', id: c.id, title: c.name, detail: join(c.teacher, c.room && `Rm ${c.room}`), href: c.source === 'powerschool' ? `/grades/${c.id}` : '/classes', done: false });
    }
  }
  for (const h of data.homework) {
    const cls = names.get(h.classId);
    if (!matches(h.title, h.category, h.description, cls)) continue;
    const synced = h.source === 'powerschool';
    add({
      kind: 'Assignment', id: h.id, title: h.title,
      detail: join(cls, day(h.dueDate) && `Due ${day(h.dueDate)}`, h.score),
      href: synced ? `/grades/${h.classId}?q=${encodeURIComponent(h.title)}` : '/tasks',
      done: synced ? !!h.score : h.completed,
    });
  }
  for (const t of data.tasks) {
    const cls = names.get(t.classId ?? '');
    if (matches(t.title, t.description, t.category, cls)) {
      add({ kind: 'Task', id: t.id, title: t.title, detail: join(cls ?? t.category, day(t.dueDate) && `Due ${day(t.dueDate)}`), href: '/tasks', done: t.completed });
    }
  }
  for (const e of data.exams) {
    const cls = names.get(e.classId);
    if (matches(e.title, e.notes, e.location, cls)) {
      add({ kind: 'Exam', id: e.id, title: e.title, detail: join(cls, day(e.date)), href: '/exams', done: !!e.date && dayjs(e.date).isBefore(dayjs(), 'day') });
    }
  }
  return results.sort((a, b) => a.rank - b.rank || a.title.localeCompare(b.title))
    .slice(0, MAX_RESULTS)
    .map(({ rank: _rank, ...r }) => r);
}
