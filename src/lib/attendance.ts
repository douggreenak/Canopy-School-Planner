/** "2 absences · 1 tardy", or null when PowerSchool gave no attendance. */
export function attendanceText({ absences, tardies }: { absences?: number; tardies?: number }): string | null {
  const count = (n: number | undefined, one: string, many: string) => (n === undefined ? null : `${n} ${n === 1 ? one : many}`);
  return [count(absences, 'absence', 'absences'), count(tardies, 'tardy', 'tardies')].filter(Boolean).join(' · ') || null;
}
