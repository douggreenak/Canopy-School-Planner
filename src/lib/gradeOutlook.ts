// ============================================================
// Grade outlook — "what letter grade might I end up with?" Pure maths shared
// by the Final Grade Calculator and the per-assignment simulator.
//
// Both ask the same question: given a monotone function gradeAt(score) that
// maps a score (0-100) on ONE remaining item to the resulting class grade,
// which score ranges give an A / B / C / D / F, and — if my scores usually
// look like a bell curve around `mean` — how likely is each?
// ============================================================

export const OUTLOOK_LETTERS = [
  { letter: 'A', min: 90 },
  { letter: 'B', min: 80 },
  { letter: 'C', min: 70 },
  { letter: 'D', min: 60 },
  { letter: 'F', min: -Infinity },
] as const;

export interface OutlookBand {
  letter: string;
  /** Lowest score on the item that still earns this letter (0 = any score). */
  from: number;
  /** Score where the next letter up starts (100 for the top band). */
  to: number;
  /** Chance the score lands in [from, to), as a 0-1 fraction. */
  probability: number;
}

export interface Outlook {
  bands: OutlookBand[]; // up to 3, lowest letter first (left → right on the bar)
  mean: number;
  sd: number;
}

// Abramowitz & Stegun 7.1.26 — plenty accurate for a probability readout.
function erf(x: number): number {
  const s = Math.sign(x);
  const a = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * a);
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-a * a);
  return s * y;
}

export function normalCdf(x: number, mean: number, sd: number): number {
  return 0.5 * (1 + erf((x - mean) / (sd * Math.SQRT2)));
}

export function normalPdf(x: number, mean: number, sd: number): number {
  const z = (x - mean) / sd;
  return Math.exp(-0.5 * z * z) / (sd * Math.sqrt(2 * Math.PI));
}

/** Typical score and spread from past percentages; spread is clamped so the curve is never a spike or a flat smear. */
export function scoreSpread(scores: number[], fallbackMean: number): { mean: number; sd: number } {
  const valid = scores.filter((s) => Number.isFinite(s));
  if (valid.length === 0) return { mean: fallbackMean, sd: 10 };
  const mean = valid.reduce((a, b) => a + b, 0) / valid.length;
  if (valid.length < 3) return { mean, sd: 10 };
  const variance = valid.reduce((a, b) => a + (b - mean) ** 2, 0) / (valid.length - 1);
  return { mean, sd: Math.min(20, Math.max(5, Math.sqrt(variance))) };
}

/** Smallest score in [0,100] for which gradeAt(score) >= target; null if even 100 can't do it. */
export function scoreNeededFor(gradeAt: (score: number) => number | undefined, target: number): number | null {
  const at = (s: number) => gradeAt(s) ?? -Infinity;
  if (at(0) >= target) return 0;
  if (at(100) < target) return null;
  let lo = 0, hi = 100;
  for (let i = 0; i < 30; i++) {
    const mid = (lo + hi) / 2;
    if (at(mid) >= target) hi = mid; else lo = mid;
  }
  return hi;
}

export function buildOutlook(
  gradeAt: (score: number) => number | undefined,
  mean: number,
  sd: number,
): Outlook | null {
  if (gradeAt(0) === undefined || gradeAt(100) === undefined) return null;
  const m = Math.min(100, Math.max(0, mean));
  const starts = OUTLOOK_LETTERS.map((l) => (l.min === -Infinity ? 0 : scoreNeededFor(gradeAt, l.min)));
  // Reachable, non-empty bands (index 0 = A = highest).
  const all: { letter: string; from: number; to: number }[] = [];
  let upper = 100;
  OUTLOOK_LETTERS.forEach((l, i) => {
    const from = starts[i];
    if (from === null) return;
    if (from < upper) all.push({ letter: l.letter, from, to: upper });
    upper = Math.min(upper, from);
  });
  if (all.length === 0) return null;

  // The band the typical score lands in, plus one neighbour either side.
  let center = all.findIndex((b) => m >= b.from && m <= b.to);
  if (center < 0) center = m < all[all.length - 1].from ? all.length - 1 : 0;
  const lo = Math.max(0, Math.min(center - 1, all.length - 3));
  const picked = all.slice(lo, lo + 3);

  const total = normalCdf(100, m, sd) - normalCdf(0, m, sd);
  const bands = picked
    .map((b) => ({ ...b, probability: Math.max(0, (normalCdf(b.to, m, sd) - normalCdf(b.from, m, sd)) / total) }))
    .reverse(); // lowest letter first
  return { bands, mean: m, sd };
}
