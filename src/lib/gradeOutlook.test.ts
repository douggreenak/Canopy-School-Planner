import { describe, it, expect } from 'vitest';
import { baseLetter, buildOutlook, fitScoreModel, isQuizOrTest, MIN_SAMPLES, modelCdf, quizTestScores, scoreNeededFor, studentTCdf } from '@/lib/gradeOutlook';
import type { Homework } from '@/types';

// Final worth 20% on top of a locked-in 78%.
const final = (score: number) => 0.8 * 78 + 0.2 * score;
const hw = (category: string, p: number | undefined, extra: Partial<Homework> = {}): Homework => ({
  id: `${category}-${Math.random()}`, classId: 'c', title: 't', description: '', dueDate: '', completed: false,
  priority: 'medium', source: 'manual', category, scorePercent: p, ...extra,
});

describe('student t distribution', () => {
  it('matches textbook values', () => {
    expect(studentTCdf(0, 5)).toBeCloseTo(0.5, 10);
    expect(studentTCdf(2.015, 5)).toBeCloseTo(0.95, 3);
    expect(studentTCdf(1.812, 10)).toBeCloseTo(0.95, 3);
    expect(studentTCdf(1, 1)).toBeCloseTo(0.75, 6); // Cauchy
    expect(studentTCdf(-2.015, 5)).toBeCloseTo(0.05, 3);
    expect(studentTCdf(Infinity, 3)).toBe(1);
    expect(studentTCdf(-Infinity, 3)).toBe(0);
  });
  it('approaches the normal curve for many samples', () => {
    expect(studentTCdf(1.96, 1000)).toBeCloseTo(0.975, 2);
  });
});

describe('baseLetter', () => {
  it('merges +/- into whole letters', () => {
    expect([100, 93, 90].map(baseLetter)).toEqual(['A', 'A', 'A']);
    expect([89.9, 87, 83, 80].map(baseLetter)).toEqual(['B', 'B', 'B', 'B']);
    expect([79.9, 77, 73, 70].map(baseLetter)).toEqual(['C', 'C', 'C', 'C']);
    expect([69.9, 67, 63, 60].map(baseLetter)).toEqual(['D', 'D', 'D', 'D']);
    expect(baseLetter(59.9)).toBe('F');
  });
});

describe('quiz/test evidence', () => {
  it('recognises quiz, test and exam categories but not the final or homework', () => {
    for (const c of ['Quizzes', 'Test', 'Tests', 'Unit Exam', 'Assessments']) expect(isQuizOrTest(c)).toBe(true);
    for (const c of ['Homework', 'Classwork', 'Final Exam', undefined]) expect(isQuizOrTest(c)).toBe(false);
  });
  it('collects only graded quiz/test scores and can leave one out', () => {
    const a = hw('Test', 80);
    const list = [a, hw('Quiz', 90), hw('Homework', 100), hw('Test', undefined), hw('Quiz', 70, { flags: 'Exempt' })];
    expect(quizTestScores(list).sort()).toEqual([80, 90]);
    expect(quizTestScores(list, a.id)).toEqual([90]);
  });
});

describe('fitScoreModel', () => {
  it('refuses to produce a probability from too little data', () => {
    expect(fitScoreModel([80, 90, 85])).toBeNull();
    expect(fitScoreModel(new Array(MIN_SAMPLES).fill(80))).not.toBeNull();
  });
  it('centres on the mean and is wider than the raw spread (uncertainty about the mean)', () => {
    const m = fitScoreModel([70, 80, 90, 80])!;
    expect(m.mean).toBe(80);
    expect(m.scale).toBeGreaterThan(m.sd);
    expect(modelCdf(m, 80)).toBeCloseTo(0.5, 8);
  });
});

describe('scoreNeededFor / buildOutlook', () => {
  it('finds the score needed for a letter', () => {
    expect(scoreNeededFor(final, 80)).toBeCloseTo(88, 1);
    expect(scoreNeededFor(final, 90)).toBeNull(); // would need 138
    expect(scoreNeededFor(final, 50)).toBe(0);
  });

  it('builds three bands, lowest first; probabilities are chances that never exceed 1 in total', () => {
    const model = fitScoreModel([60, 70, 75, 80, 85, 90, 78])!;
    const o = buildOutlook(final, model, 78)!;
    expect(o.bands.map((b) => b.letter)).toEqual(['D', 'C', 'B']);
    expect(o.bands[0].from).toBe(0);
    expect(o.bands[2].to).toBe(100);
    const sum = o.bands.reduce((s, b) => s + (b.probability ?? 0), 0);
    expect(sum + o.otherProbability).toBeCloseTo(1, 6);
    expect(o.bands[1].probability!).toBeGreaterThan(o.bands[0].probability!);
  });

  it('scores above 100 count towards the top band instead of vanishing', () => {
    const model = fitScoreModel([99, 100, 100, 98, 100])!;
    const o = buildOutlook((s) => s, model, 99)!; // grade == score
    const top = o.bands[o.bands.length - 1];
    expect(top.letter).toBe('A');
    expect(top.probability!).toBeGreaterThan(0.9);
  });

  it('with no model there are bands but no probabilities', () => {
    const o = buildOutlook(final, null, 78)!;
    expect(o.model).toBeNull();
    expect(o.bands.length).toBe(3);
    expect(o.bands.every((b) => b.probability === undefined)).toBe(true);
    expect(o.otherProbability).toBe(0);
  });

  it('returns null when nothing is reachable', () => {
    expect(buildOutlook(() => undefined, null, 80)).toBeNull();
  });
});
