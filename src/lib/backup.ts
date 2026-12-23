// ============================================================
// Account backup file: format, building and strict validation.
//
// The file is plain, UNENCRYPTED JSON holding everything in the account —
// except passwords (the PowerSchool password, other schools' passwords and
// the Canopy login itself), API tokens and sessions, none of which are ever
// written to it. Importing validates every field; nothing from the file is
// trusted blindly.
// ============================================================
import type { AccountDump, GradeSandboxOverrides, ArchivedClass } from '@/lib/db';
import type { SchoolClass, Homework, Exam, Task, ScheduleDisruption, GradeHistoryEntry, SyncLogEntry, TaskStage, PeriodOverride } from '@/types';

export const BACKUP_FORMAT = 'canopy-backup';
export const BACKUP_VERSION = 1;

export interface BackupFile extends AccountDump {
  format: typeof BACKUP_FORMAT;
  version: number;
  exportedAt: string;
  account: { username: string };
  note: string;
}

export class BackupError extends Error {}

export function buildBackup(dump: AccountDump, username: string, now = new Date()): BackupFile {
  return {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    exportedAt: now.toISOString(),
    account: { username },
    note: 'Canopy School Planner backup. This file is NOT encrypted — keep it private. It does not contain any passwords (Canopy, PowerSchool or other schools), API tokens or sessions.',
    ...dump,
  };
}

const MAX = { classes: 500, homework: 200_000, exams: 20_000, tasks: 50_000, disruptions: 20_000, gradeHistory: 100_000, archivedClasses: 5_000, syncLog: 200_000, otherSchools: 50, settings: 500 };

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

function str(v: unknown, max = 5000): string {
  if (v === undefined || v === null) return '';
  if (typeof v !== 'string') throw new BackupError('The backup file has a value of the wrong type.');
  return v.length > max ? v.slice(0, max) : v;
}
function optStr(v: unknown, max = 5000): string | undefined {
  const s = str(v, max);
  return s === '' ? undefined : s;
}
function num(v: unknown): number | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new BackupError('The backup file has a number that is not valid.');
  return v;
}
function targetPercent(v: unknown): number | undefined {
  const n = num(v);
  return n !== undefined && n >= 1 && n <= 100 ? n : undefined;
}
function bool(v: unknown): boolean {
  return v === true;
}
function arr(v: unknown, max: number, name: string): unknown[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) throw new BackupError(`The backup file's "${name}" is not a list.`);
  if (v.length > max) throw new BackupError(`The backup file has too many "${name}" entries.`);
  return v;
}
function rec(v: unknown, name: string): Obj {
  if (!isObj(v)) throw new BackupError(`The backup file has an invalid "${name}" entry.`);
  return v;
}
function reqId(o: Obj, name: string): string {
  const id = str(o.id, 191);
  if (!id) throw new BackupError(`A "${name}" entry in the backup file has no id.`);
  return id;
}
function stages(v: unknown): TaskStage[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out = v.filter(isObj).map((s) => ({ id: str(s.id, 191), label: str(s.label, 200) })).filter((s) => s.id && s.label);
  return out.length ? out : undefined;
}
function numRecord(v: unknown): Record<string, number> | undefined {
  if (!isObj(v)) return undefined;
  const out: Record<string, number> = {};
  for (const [k, n] of Object.entries(v)) if (typeof n === 'number' && Number.isFinite(n)) out[k.slice(0, 191)] = n;
  return Object.keys(out).length ? out : undefined;
}

function cls(r: unknown): SchoolClass {
  const o = rec(r, 'classes');
  const dayTimes = isObj(o.dayTimes)
    ? Object.fromEntries(Object.entries(o.dayTimes).filter(([, t]) => isObj(t)).map(([d, t]) => [Number(d), { startTime: str((t as Obj).startTime, 20), endTime: str((t as Obj).endTime, 20) }]))
    : undefined;
  return {
    id: reqId(o, 'class'), name: str(o.name, 500), teacher: str(o.teacher), room: str(o.room, 200), color: str(o.color, 50),
    period: num(o.period) ?? 0, startTime: str(o.startTime, 20), endTime: str(o.endTime, 20),
    days: Array.isArray(o.days) ? o.days.filter((d): d is number => typeof d === 'number') : [],
    dayTimes, semester: str(o.semester, 50),
    source: (['manual', 'powerschool', 'classroom'] as const).find((x) => x === o.source),
    sourceId: optStr(o.sourceId), grade: optStr(o.grade, 10), gradePercent: num(o.gradePercent),
    categoryWeights: numRecord(o.categoryWeights),
    weightSource: (['scraped', 'manual'] as const).find((x) => x === o.weightSource),
    isAp: bool(o.isAp), targetPercent: targetPercent(o.targetPercent), sortOrder: num(o.sortOrder), schoolName: optStr(o.schoolName),
  };
}
function hw(r: unknown): Homework {
  const o = rec(r, 'homework');
  return {
    id: reqId(o, 'homework'), classId: str(o.classId, 191), title: str(o.title), description: str(o.description, 20000),
    dueDate: str(o.dueDate, 20), completed: bool(o.completed), stages: stages(o.stages), stageId: optStr(o.stageId, 191),
    dueTiming: (['in_class', 'after_class'] as const).find((x) => x === o.dueTiming),
    priority: (['low', 'medium', 'high'] as const).find((x) => x === o.priority) ?? 'medium',
    source: (['manual', 'powerschool', 'classroom'] as const).find((x) => x === o.source) ?? 'manual',
    sourceId: optStr(o.sourceId), score: optStr(o.score), scorePercent: num(o.scorePercent),
    category: optStr(o.category), flags: optStr(o.flags), teacherNote: optStr(o.teacherNote, 20000),
  };
}
function exam(r: unknown): Exam {
  const o = rec(r, 'exams');
  return { id: reqId(o, 'exam'), classId: str(o.classId, 191), title: str(o.title), date: str(o.date, 20), startTime: str(o.startTime, 20), endTime: str(o.endTime, 20), location: str(o.location), notes: str(o.notes, 20000), weightPercent: num(o.weightPercent) };
}
function task(r: unknown): Task {
  const o = rec(r, 'tasks');
  return {
    id: reqId(o, 'task'), title: str(o.title), description: str(o.description, 20000), dueDate: str(o.dueDate, 20), completed: bool(o.completed),
    stages: stages(o.stages), stageId: optStr(o.stageId, 191), dueTiming: (['in_class', 'after_class'] as const).find((x) => x === o.dueTiming),
    priority: (['low', 'medium', 'high'] as const).find((x) => x === o.priority) ?? 'medium', category: str(o.category, 100) || 'General', classId: optStr(o.classId, 191),
  };
}
const DISRUPTION_TYPES = ['early_out', 'late_start', 'no_school', 'assembly', '1_6', 'day_swap', 'custom'] as const;
function disruption(r: unknown): ScheduleDisruption {
  const o = rec(r, 'disruptions');
  const type = DISRUPTION_TYPES.find((x) => x === o.type);
  if (!type) throw new BackupError('A schedule disruption in the backup file has an unknown type.');
  return {
    id: reqId(o, 'disruption'), date: str(o.date, 20), endDate: optStr(o.endDate, 20), type, label: str(o.label),
    // Period overrides are stored as opaque JSON; only the shape (a list of objects) is checked.
    periodOverrides: Array.isArray(o.periodOverrides) ? (o.periodOverrides.filter(isObj) as unknown as PeriodOverride[]) : [],
    sourceDayOfWeek: num(o.sourceDayOfWeek),
  };
}
function history(r: unknown): GradeHistoryEntry {
  const o = rec(r, 'gradeHistory');
  return { id: str(o.id, 191), classId: str(o.classId, 191), gradePercent: num(o.gradePercent), letter: optStr(o.letter, 10), semester: str(o.semester, 50), capturedAt: str(o.capturedAt, 40) };
}
function archived(r: unknown): ArchivedClass {
  const o = rec(r, 'archivedClasses');
  return { id: str(o.id, 191), name: str(o.name, 500), teacher: str(o.teacher), period: num(o.period) ?? 0, grade: optStr(o.grade, 10), gradePercent: num(o.gradePercent), isAp: bool(o.isAp), schoolYear: str(o.schoolYear, 20), archivedAt: str(o.archivedAt, 40) };
}
const CHANGE_TYPES = ['added', 'removed', 'score_changed', 'grade_changed', 'flag_changed', 'none', 'error'] as const;
function logEntry(r: unknown): SyncLogEntry {
  const o = rec(r, 'syncLog');
  const entityType = (['class', 'homework', 'sync'] as const).find((x) => x === o.entityType);
  const changeType = CHANGE_TYPES.find((x) => x === o.changeType);
  if (!entityType || !changeType) throw new BackupError('A sync-log entry in the backup file is not valid.');
  return { id: str(o.id, 191), syncId: str(o.syncId, 191), occurredAt: str(o.occurredAt, 40), entityType, entityId: str(o.entityId, 191), classId: optStr(o.classId, 191), label: str(o.label, 20000), changeType, detail: str(o.detail, 20000) };
}

/** Validates an uploaded backup and returns a clean, typed copy. Throws BackupError with a user-facing message. */
export function parseBackup(raw: unknown): BackupFile {
  if (!isObj(raw)) throw new BackupError('That file is not a Canopy backup.');
  if (raw.format !== BACKUP_FORMAT) throw new BackupError('That file is not a Canopy backup.');
  const version = num(raw.version);
  if (version === undefined || version < 1) throw new BackupError('That backup file has no valid version.');
  if (version > BACKUP_VERSION) throw new BackupError('That backup was made by a newer version of Canopy. Update the app and try again.');

  const settings: Record<string, string> = {};
  if (raw.settings !== undefined) {
    const s = rec(raw.settings, 'settings');
    const entries = Object.entries(s);
    if (entries.length > MAX.settings) throw new BackupError('The backup file has too many settings.');
    for (const [k, v] of entries) {
      if (!/^[A-Za-z0-9_.-]{1,100}$/.test(k)) continue; // ignore odd keys rather than store them
      if (typeof v === 'string' && v.length <= 100_000) settings[k] = v;
    }
  }

  let powerschool: AccountDump['powerschool'] = null;
  if (isObj(raw.powerschool)) {
    const url = str(raw.powerschool.url, 1000);
    const username = str(raw.powerschool.username, 500);
    if (url || username) powerschool = { url, username };
  }

  const classes = arr(raw.classes, MAX.classes, 'classes').map(cls);
  const sandbox: Record<string, GradeSandboxOverrides> = {};
  if (isObj(raw.gradeSandbox)) {
    for (const [classId, o] of Object.entries(raw.gradeSandbox)) {
      const clean = numRecord(o);
      if (clean) sandbox[classId] = clean;
    }
  }

  return {
    format: BACKUP_FORMAT,
    version,
    exportedAt: str(raw.exportedAt, 40),
    account: { username: isObj(raw.account) ? str(raw.account.username, 191) : '' },
    note: str(raw.note, 1000),
    settings,
    powerschool,
    classes,
    homework: arr(raw.homework, MAX.homework, 'homework').map(hw),
    exams: arr(raw.exams, MAX.exams, 'exams').map(exam),
    tasks: arr(raw.tasks, MAX.tasks, 'tasks').map(task),
    disruptions: arr(raw.disruptions, MAX.disruptions, 'disruptions').map(disruption),
    gradeHistory: arr(raw.gradeHistory, MAX.gradeHistory, 'gradeHistory').map(history),
    archivedClasses: arr(raw.archivedClasses, MAX.archivedClasses, 'archivedClasses').map(archived),
    syncLog: arr(raw.syncLog, MAX.syncLog, 'syncLog').map(logEntry),
    gradeSandbox: sandbox,
    otherSchools: arr(raw.otherSchools, MAX.otherSchools, 'otherSchools').map((r) => {
      const o = rec(r, 'otherSchools');
      return { id: reqId(o, 'school'), schoolName: str(o.schoolName, 500), url: str(o.url, 1000), username: str(o.username, 500) };
    }),
  };
}
