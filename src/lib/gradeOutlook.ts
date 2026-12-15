// ============================================================
// Grade outlook — "what letter grade might I end up with?" Pure maths shared
// by the Final Grade Calculator and the per-assignment simulator.
//
// Both ask the same question: given a monotone function gradeAt(score) that
// maps a score (0-100) on ONE remaining item to the resulting class grade,
// which score ranges give an A / B / C / D / F — and, when there is enough
// real evidence, how likely is each?
//
// Probabilities come ONLY from the student's graded quizzes and tests (the
// scores that actually predict how a test will go). With too few of them
// there is no honest probability, so none is produced — the letter ranges are
// still shown. Letters are whole letters (A, B, C, D, F): +/- are merged.
// ============================================================
import type { Homework } from '@/types';
import { gradedPercent } from '@/lib/gradeEngine';

export const OUTLOOK_LETTERS = [
  { letter: 'A', min: 90 },
  { letter: 'B', min: 80 },
  { letter: 'C', min: 70 },
  { letter: 'D', min: 60 },
  { letter: 'F', min: -Infinity },
] as const;

/** Fewest quiz/test scores we will base a probability on. */
export const MIN_SAMPLES = 4;

/** Whole letter (A/B/C/D/F) for a percent — the +/- variants are merged. */
export function baseLetter(percent: number): string {
  for (const { letter, min } of OUTLOOK_LETTERS) if (percent >= min) return letter;
  return 'F';
}

// ---- Which scores count as evidence ----

/** Quiz / test / exam style categories (the final exam itself excluded). */
export function isQuizOrTest(category: string | undefined): boolean {
  if (!category) return false;
  if (/final/i.test(category)) return false;
  return /quiz|test|exam|assessment/i.test(category);
}

/** Graded quiz & test percentages for a class, optionally leaving one assignment out. */
export function quizTestScores(homework: Homework[], excludeId?: string): number[] {
  const out: number[] = [];
  for (const h of homework) {
    if (h.id === excludeId || !isQuizOrTest(h.category)) continue;
    const p = gradedPercent(h);
    if (p !== undefined) out.push(p);
  }
  return out;
}

// ---- Distribution maths ----

// Lanczos log-gamma (g=7, n=9).
function lnGamma(z: number): number {
  const c = [0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313,
    -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
  if (z < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * z)) - lnGamma(1 - z);
  z -= 1;
  let x = c[0];
  for (let i = 1; i < 9; i++) x += c[i] / (z + i);
  const t = z + 7.5;
  return 0.5 * Math.log(2 * Math.PI) + (z + 0.5) * Math.log(t) - t + Math.log(x);
}

// Continued fraction for the regularised incomplete beta (Numerical Recipes betacf).
function betacf(a: number, b: number, x: number): number {
  const TINY = 1e-300;
  let c = 1;
  let d = 1 - ((a + b) * x) / (a + 1);
  if (Math.abs(d) < TINY) d = TINY;
  d = 1 / d;
  let h = d;
  for (let m = 1; m <= 200; m++) {
    const m2 = 2 * m;
    let aa = (m * (b - m) * x) / ((a + m2 - 1) * (a + m2));
    d = 1 + aa * d; if (Math.abs(d) < TINY) d = TINY;
    c = 1 + aa / c; if (Math.abs(c) < TINY) c = TINY;
    d = 1 / d; h *= d * c;
    aa = (-(a + m) * (a + b + m) * x) / ((a + m2) * (a + m2 + 1));
    d = 1 + aa * d; if (Math.abs(d) < TINY) d = TINY;
    c = 1 + aa / c; if (Math.abs(c) < TINY) c = TINY;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < 1e-14) break;
  }
  return h;
}

function regIncBeta(x: number, a: number, b: number): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const bt = Math.exp(lnGamma(a + b) - lnGamma(a) - lnGamma(b) + a * Math.log(x) + b * Math.log(1 - x));
  return x < (a + 1) / (a + b + 2) ? (bt * betacf(a, b, x)) / a : 1 - (bt * betacf(b, a, 1 - x)) / b;
}

/** CDF of Student's t with `df` degrees of freedom. */
export function studentTCdf(t: number, df: number): number {
  if (t === Infinity) return 1;
  if (t === -Infinity) return 0;
  const x = df / (df + t * t);
  const tail = 0.5 * regIncBeta(x, df / 2, 0.5);
  return t >= 0 ? 1 - tail : tail;
}

export function studentTPdf(t: number, df: number): number {
  return Math.exp(lnGamma((df + 1) / 2) - lnGamma(df / 2)) / Math.sqrt(df * Math.PI) * Math.pow(1 + (t * t) / df, -(df + 1) / 2);
}

/**
 * Predictive model for the NEXT quiz/test score, fitted from past ones. A
 * Student-t (not a plain bell curve) because a handful of scores says little
 * about the true spread: the scale includes the uncertainty in the mean
 * (× √(1 + 1/n)) and the tails are heavier when there is less data.
 */
export interface ScoreModel {
  n: number;
  mean: number;
  /** Sample standard deviation of the past scores. */
  sd: number;
  /** Scale of the predictive distribution. */
  scale: number;
  df: number;
}

export function fitScoreModel(scores: number[]): ScoreModel | null {
  const valid = scores.filter((s) => Number.isFinite(s));
  const n = valid.length;
  if (n < MIN_SAMPLES) return null;
  const mean = valid.reduce((a, b) => a + b, 0) / n;
  const sd = Math.sqrt(valid.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1));
  // A floor of 2 points: scores are never perfectly repeatable, and a zero
  // spread would claim certainty the data can't support.
  const scale = Math.max(2, sd) * Math.sqrt(1 + 1 / n);
  return { n, mean, sd, scale, df: n - 1 };
}

/** P(score <= x) under the model. */
export function modelCdf(m: ScoreModel, x: number): number {
  return studentTCdf((x - m.mean) / m.scale, m.df);
}

export function modelPdf(m: ScoreModel, x: number): number {
  return studentTPdf((x - m.mean) / m.scale, m.df) / m.scale;
}

// ---- Bands ----

export interface OutlookBand {
  letter: string;
  /** Lowest score on the item that still earns this letter (0 = any score). */
  from: number;
  /** Score where the next letter up starts (100 for the top band). */
  to: number;
  /** Chance the score lands in this band (0-1); undefined when there is no model. */
  probability?: number;
}

export interface Outlook {
  bands: OutlookBand[]; // up to 3, lowest letter first (left → right on the bar)
  /** Present only when there were enough quiz/test scores for an honest probability. */
  model: ScoreModel | null;
  /** Chance of landing in a letter band not shown on the bar (0-1); 0 without a model. */
  otherProbability: number;
  /** Score the bar is centred on (the typical score, or the fallback when no model). */
  center: number;
  /** Class grade you'd finish with if you score the typical score (undefined without a model). */
  centerGrade?: number;
}

/** Smallest score in [0,100] for which gradeAt(score) >= target; null if even 100 can't do it. */
export function scoreNeededFor(gradeAt: (score: number) => number | undefined, target: number): number | null {
  const at = (s: number) => gradeAt(s) ?? -Infinity;
  if (at(0) >= target) return 0;
  if (at(100) < target) return null;
  let lo = 0, hi = 100;
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    if (at(mid) >= target) hi = mid; else lo = mid;
  }
  return hi;
}

/**
 * @param gradeAt   class grade as a function of the score on the one item
 * @param model     fitted quiz/test model, or null when there isn't enough data (then no probabilities)
 * @param fallbackCenter where to centre the three bands when there is no model
 */
export function buildOutlook(
  gradeAt: (score: number) => number | undefined,
  model: ScoreModel | null,
  fallbackCenter: number,
): Outlook | null {
  if (gradeAt(0) === undefined || gradeAt(100) === undefined) return null;
  const center = Math.min(100, Math.max(0, model ? model.mean : fallbackCenter));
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
  let c = all.findIndex((b) => center >= b.from && center <= b.to);
  if (c < 0) c = center < all[all.length - 1].from ? all.length - 1 : 0;
  const lo = Math.max(0, Math.min(c - 1, all.length - 3));
  const picked = all.slice(lo, lo + 3);

  // Scores above 100 (extra credit) count as the top band, below 0 as the bottom one.
  const edge = (v: number, atTop: boolean) => (v >= 100 && atTop ? Infinity : v <= 0 && !atTop ? -Infinity : v);
  const bands: OutlookBand[] = picked
    .map((b) => ({
      ...b,
      probability: model
        ? Math.max(0, modelCdf(model, edge(b.to, true)) - modelCdf(model, edge(b.from, false)))
        : undefined,
    }))
    .reverse(); // lowest letter first
  const shown = bands.reduce((s, b) => s + (b.probability ?? 0), 0);
  return { bands, model, otherProbability: model ? Math.max(0, 1 - shown) : 0, center, centerGrade: model ? gradeAt(center) : undefined };
}
