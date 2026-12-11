import { describe, it, expect } from 'vitest';
import { buildOutlook, normalCdf, scoreNeededFor, scoreSpread } from '@/lib/gradeOutlook';

// Final worth 20% on top of a locked-in 78%.
const final = (score: number) => 0.8 * 78 + 0.2 * score;

describe('gradeOutlook', () => {
  it('finds the score needed for a letter', () => {
    expect(scoreNeededFor(final, 80)).toBeCloseTo(88, 1);
    expect(scoreNeededFor(final, 90)).toBeNull(); // would need 138
    expect(scoreNeededFor(final, 50)).toBe(0);
  });

  it('builds three bands around the typical score, lowest letter first, probabilities sum to 1', () => {
    const o = buildOutlook(final, 78, 10)!;
    expect(o.bands.map((b) => b.letter)).toEqual(['D', 'C', 'B']);
    expect(o.bands[0].from).toBe(0);
    expect(o.bands[2].to).toBe(100);
    expect(o.bands.reduce((s, b) => s + b.probability, 0)).toBeCloseTo(1, 5);
    expect(o.bands[1].probability).toBeGreaterThan(o.bands[0].probability);
  });

  it('returns null when nothing is reachable', () => {
    expect(buildOutlook(() => undefined, 80, 10)).toBeNull();
  });

  it('clamps spread and handles few scores', () => {
    expect(scoreSpread([], 77)).toEqual({ mean: 77, sd: 10 });
    expect(scoreSpread([90, 90, 90], 0).sd).toBe(5);
    expect(normalCdf(0, 0, 1)).toBeCloseTo(0.5, 5);
  });
});
