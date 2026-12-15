'use client';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import { alpha, useTheme } from '@mui/material/styles';
import { baseLetter, MIN_SAMPLES, modelPdf, type Outlook } from '@/lib/gradeOutlook';

interface Props {
  outlook: Outlook;
  /** What the x-axis score is, e.g. "final exam" — used in the caption/aria label. */
  what: string;
  /** Optional second marker (e.g. the simulator slider). */
  marker?: number;
  /** How many graded quiz/test scores exist (for the "not enough data" note). */
  sampleCount?: number;
  /** Replaces the default "not enough data" note when no probability can be shown. */
  noProbabilityReason?: string;
}

const W = 300;
const CURVE_H = 90;
const BAR_Y = CURVE_H + 4;
const BAR_H = 26;
const H = BAR_Y + BAR_H + 22;
const x = (score: number) => (Math.min(100, Math.max(0, score)) / 100) * W;

// Traffic-light bar of letter grades (A, B, C, D, F — no +/-). When there are
// enough quiz/test scores, a bell curve of likely scores sits on top of it with
// the chance of each letter; otherwise only the bar is shown.
export default function GradeOutlookChart({ outlook, what, marker, sampleCount = 0, noProbabilityReason }: Props) {
  const theme = useTheme();
  const { bands, model } = outlook;

  const color = (letter: string) =>
    letter === 'A' || letter === 'B' ? theme.palette.success.main
      : letter === 'C' ? theme.palette.warning.main
        : theme.palette.error.main;

  let line = '';
  let area = '';
  if (model) {
    const peak = Math.max(...Array.from({ length: 101 }, (_, s) => modelPdf(model, s)));
    const pts: [number, number][] = [];
    for (let s = 0; s <= 100; s += 1) pts.push([x(s), CURVE_H - (modelPdf(model, s) / peak) * (CURVE_H - 26)]);
    line = pts.map(([px, py], i) => `${i ? 'L' : 'M'}${px.toFixed(1)},${py.toFixed(1)}`).join(' ');
    area = `${line} L${W},${CURVE_H} L0,${CURVE_H} Z`;
  }

  const top = model ? 0 : CURVE_H - 6; // no curve → crop the empty space above the bar
  const viewH = H - top;
  const pct = (p: number) => (p > 0 && p < 0.005 ? '<1' : String(Math.round(p * 100)));

  return (
    <Box>
      <svg
        viewBox={`0 ${top} ${W} ${viewH}`}
        width="100%"
        role="img"
        aria-label={`Letter grade ranges by ${what} score: ${bands.map((b) => `${b.letter} from ${b.from.toFixed(1)}`).join(', ')}${model ? `. Chance of each: ${bands.map((b) => `${b.letter} ${pct(b.probability ?? 0)}%`).join(', ')}` : ''}`}
        style={{ display: 'block', overflow: 'visible' }}
      >
        {model && (
          <>
            <defs>
              <clipPath id="outlook-curve-clip"><path d={area} /></clipPath>
            </defs>
            <g clipPath="url(#outlook-curve-clip)">
              {bands.map((b) => (
                <rect key={b.letter} x={x(b.from)} y={0} width={x(b.to) - x(b.from)} height={CURVE_H} fill={alpha(color(b.letter), 0.28)} />
              ))}
            </g>
            <path d={line} fill="none" stroke={theme.palette.primary.main} strokeWidth={2} />
            <line x1={0} x2={W} y1={CURVE_H} y2={CURVE_H} stroke={theme.palette.divider} />
          </>
        )}

        {/* traffic-light bar */}
        {bands.map((b) => {
          const w = x(b.to) - x(b.from);
          return (
            <g key={b.letter}>
              <rect x={x(b.from)} y={BAR_Y} width={w} height={BAR_H} fill={alpha(color(b.letter), 0.75)} stroke={theme.palette.background.paper} strokeWidth={1} />
              {w > 14 && (
                <text x={x(b.from) + w / 2} y={BAR_Y + BAR_H / 2 + 5} textAnchor="middle" fontSize={14} fontWeight={700} fill={theme.palette.common.white}>
                  {b.letter}
                </text>
              )}
            </g>
          );
        })}

        {/* boundary labels */}
        {bands.slice(1).map((b) => (
          <text key={`t${b.letter}`} x={x(b.from)} y={BAR_Y + BAR_H + 14} textAnchor="middle" fontSize={10} fill={theme.palette.text.secondary}>
            {b.from.toFixed(1)}
          </text>
        ))}

        {/* typical score (only when it is backed by data) */}
        {model && (
          <>
            <line x1={x(model.mean)} x2={x(model.mean)} y1={16} y2={BAR_Y + BAR_H + 4} stroke={theme.palette.primary.main} strokeWidth={2} />
            <text x={Math.min(W - 40, Math.max(40, x(model.mean)))} y={10} textAnchor="middle" fontSize={11} fontWeight={700} fill={theme.palette.primary.main} stroke={theme.palette.background.paper} strokeWidth={3} paintOrder="stroke">
              typical score {Math.round(model.mean)}%
            </text>
          </>
        )}
        {marker !== undefined && (
          <line x1={x(marker)} x2={x(marker)} y1={BAR_Y - 6} y2={BAR_Y + BAR_H + 4} stroke={theme.palette.text.primary} strokeWidth={2} strokeDasharray="3 2" />
        )}
      </svg>

      {model ? (
        <>
          <Box sx={{ display: 'flex', justifyContent: 'center', gap: 2, flexWrap: 'wrap', mt: 0.5 }}>
            {[...bands].reverse().map((b) => (
              <Typography key={b.letter} variant="caption" sx={{ fontWeight: 600 }}>
                <Box component="span" sx={{ color: color(b.letter) }}>{b.letter}</Box> {pct(b.probability ?? 0)}%
              </Typography>
            ))}
            {outlook.otherProbability >= 0.005 && (
              <Typography variant="caption" color="text.secondary">other grades {pct(outlook.otherProbability)}%</Typography>
            )}
          </Box>
          <Typography variant="caption" color="text.secondary" sx={{ display: 'block', textAlign: 'center', mt: 0.5 }}>
            {outlook.centerGrade !== undefined && (
              <>
                <b>A typical {Math.round(model.mean)}% on the {what} would finish the class at {outlook.centerGrade.toFixed(1)}% ({baseLetter(outlook.centerGrade)}).</b>{' '}
              </>
            )}
            Probability is calculated from the data of your {model.n} graded quizzes and tests (average {model.mean.toFixed(0)}%, typical swing ±{model.sd.toFixed(0)} points). The bell curve shows how likely each {what} score is; the bar shows the letter grade you&apos;d finish the class with.
          </Typography>
        </>
      ) : (
        <Typography variant="caption" color="text.secondary" sx={{ display: 'block', textAlign: 'center', mt: 0.5 }}>
          {noProbabilityReason
            ?? `No probability shown: it is calculated from your graded quizzes and tests, and you have ${sampleCount} (at least ${MIN_SAMPLES} are needed for a trustworthy estimate).`}
          {' '}The bar shows the letter grade you&apos;d finish the class with for each {what} score.
        </Typography>
      )}
    </Box>
  );
}
