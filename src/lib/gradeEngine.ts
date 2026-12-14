// Pure grade-math functions — no DB/fetch dependencies.
// All percent values are 0–100. See "The grade model" below for how a class
// grade is computed; results are labeled "estimated" in the UI because they
// are our recalculation, not PowerSchool's own number.

import type { Homework } from '@/types';
import { parseScorePercent, extraCreditPoints, isExtraCreditItem } from '@/lib/grades';

/**
 * Whole-letter-grade 4.0-scale GPA points for a percent grade (0-100) — A is
 * 4, B is 3, C is 2, D is 1, F is 0. A +/- modifier changes the displayed
 * letter (see letterFromPercent in grades.ts) but NOT the GPA points: an A-
 * still earns the full 4.0, exactly like a plain A, not a fractional 3.7.
 * This is a deliberate choice, not an oversight — a prior version used the
 * more granular scale some schools do (A=4.0, A-=3.7, B+=3.3, …), which is
 * why an A- used to visibly pull a GPA below 4.0.
 */
export function unweightedGpaPoints(percent: number): number {
  if (percent >= 90) return 4.0; // A, A-
  if (percent >= 80) return 3.0; // B+, B, B-
  if (percent >= 70) return 2.0; // C+, C, C-
  if (percent >= 60) return 1.0; // D+, D, D-
  return 0.0; // F
}

/**
 * Weighted grade points. Standard AP weighting: +1.0 added to the 4.0-scale
 * unweighted points for an AP class (so an AP "A" registers as 5.0 instead
 * of 4.0). Non-AP classes are numerically identical to unweightedGpaPoints —
 * this is the function every "weighted GPA" display should call.
 */
export function weightedGpaPoints(percent: number, isAp?: boolean): number {
  return unweightedGpaPoints(percent) + (isAp ? 1.0 : 0);
}

/** Category names compare case/punctuation-insensitively ("Tests" == "tests", "Quizzes/Labs" == "quizzes labs"). */
function normCat(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '');
}

/**
 * Assignment category names rarely match the weight table's names exactly
 * ("Quizzes - Short Writes" scores into the "Quiz" weight, "Tests" into
 * "Test"), so one name matching the start of the other counts as a match.
 */
function categoriesMatch(a: string, b: string): boolean {
  const x = normCat(a);
  const y = normCat(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  return short.length >= 3 && long.startsWith(short);
}

// ---------------------------------------------------------------------------
// The grade model. PowerSchool computes a class grade one of two ways:
//   • weighted classes — each category's percent is (points earned ÷ points
//     possible) across that category's graded items, then the category
//     percents are combined by the weight table (categories with nothing
//     graded yet drop out and the rest are re-normalised);
//   • points classes (no weight table) — total points earned ÷ total possible.
// Everything below mirrors that, so a 100-point test moves a grade far more
// than a 5-point worksheet. When an item's points aren't known (the score
// text is a bare percent or letter) its points possible are estimated from
// the other items so one oddly-formatted score can't skew the result; if no
// item has points at all, items count equally (a plain mean of percents).
// ---------------------------------------------------------------------------

/** Items flagged Exempt are left out of the grade entirely. */
function isExempt(h: Homework): boolean {
  return !!h.flags && /exempt/i.test(h.flags);
}

/** The percent an assignment counts for, or undefined while ungraded / exempt. A bare number with no "/total" is NOT treated as a percent (it is a points value of unknown size). */
export function gradedPercent(h: Homework): number | undefined {
  if (isExempt(h)) return undefined;
  if (h.scorePercent !== undefined && Number.isFinite(h.scorePercent)) return h.scorePercent;
  const p = parseScorePercent(h.score);
  return p === null ? undefined : p;
}

/** Points possible parsed from score text like "18/20" or "--/30"; undefined when not shown. */
export function pointsPossible(h: Homework): number | undefined {
  const m = (h.score ?? '').match(/\/\s*(\d+(?:\.\d+)?)/);
  if (!m) return undefined;
  const n = parseFloat(m[1]);
  return n > 0 ? n : undefined;
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/** Points-weighted percent over a set of graded items (see model notes above). Extra-credit items ("10/0") add their earned points to the total without adding any points possible. */
export function pooledPercent(items: Homework[]): { percent: number; estimated: boolean } | undefined {
  let extraEarned = 0;
  const regular: Homework[] = [];
  for (const h of items) {
    const ec = isExempt(h) ? null : extraCreditPoints(h.score);
    if (ec !== null) extraEarned += ec;
    else regular.push(h);
  }
  const graded = regular
    .map((h) => ({ percent: gradedPercent(h), possible: pointsPossible(h) }))
    .filter((x): x is { percent: number; possible: number | undefined } => x.percent !== undefined);
  if (graded.length === 0) return undefined;
  const known = graded.filter((g) => g.possible !== undefined).map((g) => g.possible as number);
  if (known.length === 0) {
    // No item has points: extra credit can't be placed on a percent scale, so it's ignored here.
    return { percent: graded.reduce((s, g) => s + g.percent, 0) / graded.length, estimated: false };
  }
  const fill = median(known);
  let earned = extraEarned;
  let possible = 0;
  for (const g of graded) {
    const p = g.possible ?? fill;
    earned += (g.percent / 100) * p;
    possible += p;
  }
  return { percent: (earned / possible) * 100, estimated: known.length < graded.length };
}

/** Percent for one weight category (points-weighted over its graded items). */
export function categoryAverage(assignments: Homework[], category: string): number | undefined {
  return pooledPercent(assignments.filter((h) => categoriesMatch(h.category ?? '', category)))?.percent;
}

/** The one weight category an assignment belongs to: an exact (normalised) name match wins, otherwise the closest prefix match. Never more than one, so nothing is counted twice. */
function bestCategory(category: string | undefined, weightNames: string[]): string | undefined {
  const x = normCat(category ?? '');
  if (!x) return undefined;
  const exact = weightNames.find((n) => normCat(n) === x);
  if (exact) return exact;
  let best: string | undefined;
  let bestDiff = Infinity;
  for (const n of weightNames) {
    if (!categoriesMatch(category ?? '', n)) continue;
    const diff = Math.abs(normCat(n).length - x.length);
    if (diff < bestDiff) { best = n; bestDiff = diff; }
  }
  return best;
}

function weightedCalc(
  assignments: Homework[],
  weights: Record<string, number>,
): { grade: number; estimated: boolean } | undefined {
  const names = Object.keys(weights).filter((n) => weights[n] > 0);
  const buckets = new Map<string, Homework[]>();
  for (const h of assignments) {
    const cat = bestCategory(h.category, names);
    if (!cat) continue;
    const arr = buckets.get(cat) ?? [];
    arr.push(h);
    buckets.set(cat, arr);
  }
  const active: { weight: number; avg: number }[] = [];
  let estimated = false;
  for (const [cat, items] of buckets) {
    const r = pooledPercent(items);
    if (r) {
      active.push({ weight: weights[cat], avg: r.percent });
      if (r.estimated) estimated = true;
    }
  }
  if (active.length === 0) return undefined;
  const total = active.reduce((s, { weight }) => s + weight, 0);
  return { grade: active.reduce((s, { weight, avg }) => s + (weight / total) * avg, 0), estimated };
}

/**
 * Weighted overall grade. Renormalizes weights over only the categories that
 * have at least one graded item, so an empty Quizzes bucket doesn't drag the grade.
 */
export function overallGrade(
  assignments: Homework[],
  weights: Record<string, number>,
): number | undefined {
  return weightedCalc(assignments, weights)?.grade;
}

/** Whether an assignment's category is one the weight table knows about (otherwise it can't move a weighted grade). */
export function categoryIsWeighted(category: string | undefined, weights: Record<string, number>): boolean {
  return bestCategory(category, Object.keys(weights).filter((n) => weights[n] > 0)) !== undefined;
}

/**
 * What-if projection: inject a hypothetical assignment into the given category
 * and return the projected overall grade.
 */
export function simulateWhatIf(
  assignments: Homework[],
  weights: Record<string, number>,
  hypothesis: { category: string; percent: number },
): number | undefined {
  const fake: Homework = {
    id: '__whatif__',
    classId: '',
    title: 'Hypothetical',
    description: '',
    dueDate: '',
    completed: false,
    priority: 'medium',
    source: 'manual',
    scorePercent: hypothesis.percent,
    category: hypothesis.category,
  };
  return overallGrade([...assignments, fake], weights);
}

/**
 * What-if projection for ONE SPECIFIC existing assignment: swap its score
 * for a hypothetical one (rather than injecting a new item, like
 * simulateWhatIf above) and return the projected overall grade. Works just
 * as well on an already-graded assignment ("what if I'd gotten an 85
 * instead of a 70") as on a still-ungraded one ("what if I get a 95 on
 * this") — either way the target assignment's category average, and
 * therefore the overall grade, recomputes with that one score swapped in.
 * Every other assignment (including other ungraded ones) is left exactly
 * as-is.
 */
export function simulateScoreChange(
  assignments: Homework[],
  weights: Record<string, number>,
  assignmentId: string,
  percent: number,
): number | undefined {
  const updated = assignments.map((h) =>
    h.id === assignmentId ? { ...h, scorePercent: percent } : h,
  );
  return overallGrade(updated, weights);
}

/**
 * Find which assignment most moved the overall grade between two snapshots.
 * Compares "after" against "before" by sourceId/id. Returns the largest
 * contributor and the approximate grade delta it caused.
 */
export function mostImpactfulAssignment(
  after: Homework[],
  before: Homework[],
  weights: Record<string, number>,
): { assignment: Homework; delta: number } | undefined {
  const beforeById = new Map(before.map((h) => [h.sourceId ?? h.id, h]));
  const current = calcGrade(after, weights);
  if (current.grade === undefined) return undefined;

  // Each changed assignment is judged by what the class grade would be with
  // ONLY that assignment put back to its old score, using the same grade
  // model as everything else (category weights when the class has them,
  // total points when it doesn't). That makes a test in a 40% category — or
  // a 100-point test in a points-based class — outweigh a small extra-credit
  // item, instead of every item counting the same within its category.
  const candidates: { assignment: Homework; delta: number }[] = [];
  for (const hw of after) {
    const old = beforeById.get(hw.sourceId ?? hw.id);
    if (!old || hw.scorePercent === old.scorePercent) continue;
    if (hw.scorePercent !== undefined && old.scorePercent !== undefined && Math.abs(hw.scorePercent - old.scorePercent) < 0.01) continue;

    const reverted = after.map((h) => (h.id === hw.id ? { ...h, scorePercent: old.scorePercent } : h));
    const without = calcGrade(reverted, weights);
    if (without.grade === undefined || without.method !== current.method) continue;
    const delta = current.grade - without.grade;
    if (Math.abs(delta) < 0.001) continue;
    candidates.push({ assignment: hw, delta });
  }

  if (candidates.length === 0) return undefined;
  return candidates.reduce((best, c) => Math.abs(c.delta) > Math.abs(best.delta) ? c : best);
}

/**
 * Rank "Missing"-flagged assignments by the grade hit of scoring a 0 vs. not
 * being there at all. Largest potential hit first. Skips already-scored items.
 */
export function missingWorkImpact(
  assignments: Homework[],
  weights: Record<string, number>,
): { homework: Homework; gradeImpactPercent: number }[] {
  const missing = assignments.filter(
    (h) => h.flags && /missing/i.test(h.flags) && h.scorePercent === undefined,
  );
  if (missing.length === 0) return [];

  const baseGrade = calcGrade(assignments, weights).grade ?? 100;

  const results = missing.map((hw) => {
    const withZero: Homework = { ...hw, scorePercent: 0 };
    const projected = calcGrade(
      [...assignments.filter((h) => h.id !== hw.id), withZero],
      weights,
    ).grade ?? baseGrade;
    return { homework: hw, gradeImpactPercent: Math.max(0, baseGrade - projected) };
  });

  return results.sort((a, b) => b.gradeImpactPercent - a.gradeImpactPercent);
}

export interface GradePrediction {
  /** The class grade today — PowerSchool's own when we have it, else our calculation. */
  oldGrade?: number;
  /** The class grade if the assignment scored the simulated percent. */
  newGrade?: number;
  /** 'weighted' = real category weights were applied; 'average' = no usable category weights, so it's computed from total points (or an equal-weight mean when points are unknown) — an estimate. */
  method: 'weighted' | 'average';
  /** True when some items' points possible had to be estimated. */
  estimated?: boolean;
  /** Our recalculated current grade minus PowerSchool's, when both exist. A big gap means the estimate is less trustworthy. */
  modelGap?: number;
}

export function calcGrade(assignments: Homework[], weights: Record<string, number>): { grade?: number; method: 'weighted' | 'average'; estimated: boolean } {
  const weighted = weightedCalc(assignments, weights);
  if (weighted) return { grade: weighted.grade, method: 'weighted', estimated: weighted.estimated };
  const pooled = pooledPercent(assignments);
  if (!pooled) return { grade: undefined, method: 'average', estimated: false };
  return { grade: pooled.percent, method: 'average', estimated: pooled.estimated };
}

/**
 * Projects the class grade after `updated` replaces `assignments`, anchored on
 * PowerSchool's own grade (when known): the old grade shown is exactly what
 * the student sees, and the change is our calculated difference between the
 * two states. Both states always go through the same model — a weighted
 * grade is never compared against a points grade.
 */
export function projectGrade(
  assignments: Homework[],
  updated: Homework[],
  weights: Record<string, number>,
  officialGrade?: number | null,
): GradePrediction {
  const before = calcGrade(assignments, weights);
  const after = calcGrade(updated, weights);
  const estimated = before.estimated || after.estimated;
  const modelGap = officialGrade != null && before.grade !== undefined && before.method === after.method
    ? before.grade - officialGrade
    : undefined;
  if (officialGrade != null && before.grade !== undefined && after.grade !== undefined && before.method === after.method) {
    return { oldGrade: officialGrade, newGrade: Math.max(0, officialGrade + (after.grade - before.grade)), method: after.method, estimated, modelGap };
  }
  return { oldGrade: officialGrade ?? before.grade, newGrade: after.grade, method: after.method, estimated, modelGap };
}

/**
 * Predicts the class grade if ONE assignment scored `percent` (see projectGrade).
 */
export function predictGradeChange(
  assignments: Homework[],
  weights: Record<string, number>,
  assignmentId: string,
  percent: number,
  officialGrade?: number | null,
): GradePrediction {
  const updated = assignments.map((h) => (h.id === assignmentId ? withPercent(h, percent) : h));
  return projectGrade(assignments, updated, weights, officialGrade);
}

/**
 * A copy of the assignment with a pretend score (and no longer exempt, since a
 * pretend score is meant to count). For a ZERO-points-possible extra-credit
 * item the value is POINTS earned ("10/0"), not a percent.
 */
function withPercent(h: Homework, value: number): Homework {
  const flags = h.flags ? h.flags.replace(/exempt/gi, '').replace(/\s{2,}/g, ' ').trim() : h.flags;
  if (isExtraCreditItem(h)) {
    return { ...h, score: `${value}/0`, scorePercent: undefined, flags: flags || undefined };
  }
  return { ...h, scorePercent: value, flags: flags || undefined };
}

/** Key a pretend score is stored under: stable across syncs when PowerSchool gave the item an id. */
export function overrideKey(h: Homework): string {
  return h.sourceId ?? h.id;
}

/** The assignments with pretend scores applied (key = overrideKey). */
export function applyOverrides(assignments: Homework[], overrides: Record<string, number>): Homework[] {
  return assignments.map((h) => {
    const v = overrides[overrideKey(h)];
    return v === undefined ? h : withPercent(h, v);
  });
}
