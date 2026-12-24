// What the next assignments need to score for a class grade to reach (or stay
// at) the student's target. Uses the same model as the grade sandbox.
import { projectGrade, pointsPossible, categoryIsWeighted } from '@/lib/gradeEngine';
import type { Homework } from '@/types';

export interface TargetStep {
  /** Weight category, or '' for a class graded on total points. */
  category: string;
  /** Size of assignment assumed (the usual one), when points are known. */
  points?: number;
  /** Lowest whole percent on ONE more assignment that gets there; null if even 100% doesn't. */
  needed: number | null;
  /** When one isn't enough: how many 100% scores would be, or null beyond MAX_PERFECT. */
  perfects: number | null;
}

export const MAX_PERFECT = 20;

function usualPoints(items: Homework[]): number | undefined {
  const known = items.map(pointsPossible).filter((p): p is number => p !== undefined).sort((a, b) => a - b);
  return known.length ? known[Math.floor(known.length / 2)] : undefined;
}

export function targetPlan(homework: Homework[], weights: Record<string, number>, grade: number, target: number): TargetStep[] {
  const weighted = Object.keys(weights).filter((n) => weights[n] > 0);
  return (weighted.length ? weighted : ['']).flatMap((category): TargetStep[] => {
    const points = usualPoints(category ? homework.filter((h) => categoryIsWeighted(h.category, { [category]: 1 })) : homework) ?? usualPoints(homework);
    const extra = (percent: number, n: number) => Array.from({ length: n }, (_, i) => ({
      id: `__target-${i}`, classId: '', title: '', description: '', dueDate: '', completed: false, priority: 'medium' as const, source: 'manual' as const,
      category: category || undefined,
      score: points ? `${(percent / 100) * points}/${points}` : undefined,
      scorePercent: percent,
    }));
    const after = (percent: number, n = 1) => projectGrade(homework, [...homework, ...extra(percent, n)], weights, grade).newGrade;
    const reaches = (percent: number, n = 1) => (after(percent, n) ?? -1) >= target - 1e-9;

    // Nothing graded to compare against: say nothing rather than guess.
    if (projectGrade(homework, homework, weights, grade).newGrade === undefined || after(100) === undefined) return [];
    if (reaches(100)) {
      let low = 0;
      let high = 100;
      while (low < high) {
        const mid = Math.floor((low + high) / 2);
        if (reaches(mid)) high = mid;
        else low = mid + 1;
      }
      return [{ category, points, needed: low, perfects: null }];
    }
    let perfects: number | null = null;
    for (let n = 2; n <= MAX_PERFECT && perfects === null; n++) if (reaches(100, n)) perfects = n;
    return [{ category, points, needed: null, perfects }];
  });
}
