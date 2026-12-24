import { describe, it, expect } from 'vitest';
import { targetPlan } from './targetPlan';
import type { Homework } from '@/types';

const item = (score: number, category?: string, points = 10) => ({
  id: `${category}${score}${Math.random()}`, category, score: `${(score * points) / 100}/${points}`, scorePercent: score,
}) as Homework;

describe('targetPlan', () => {
  it('finds the lowest score that reaches the target on total points', () => {
    // 80 on 40 points; one more 10-pointer must give (32 + x) / 50 >= 82% → 90.
    const work = [item(80), item(80), item(80), item(80)];
    expect(targetPlan(work, {}, 80, 82)).toEqual([{ category: '', points: 10, needed: 90, perfects: null }]);
  });

  it('counts perfect scores when one is not enough', () => {
    // (32 + 10n) / (40 + 10n) >= 90% → n = 4.
    const work = [item(80), item(80), item(80), item(80)];
    expect(targetPlan(work, {}, 80, 90)).toEqual([{ category: '', points: 10, needed: null, perfects: 4 }]);
  });

  it('answers per weight category, including how low is still safe', () => {
    const work = [item(95, 'Tests', 100), item(95, 'Homework')];
    const plan = targetPlan(work, { Tests: 70, Homework: 30 }, 95, 90);
    expect(plan.map((p) => [p.category, p.points])).toEqual([['Tests', 100], ['Homework', 10]]);
    expect(plan[0].needed).toBeGreaterThan(75);
    expect(plan[0].needed).toBeLessThan(plan[0].needed! + 1);
    expect(plan[1].needed).toBeLessThan(plan[0].needed!);
  });

  it('says nothing without graded work', () => {
    expect(targetPlan([], {}, 90, 95)).toEqual([]);
  });
});
