'use client';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import { alpha, useTheme } from '@mui/material/styles';
import { normalPdf, type Outlook } from '@/lib/gradeOutlook';

interface Props {
  outlook: Outlook;
  /** What the x-axis score is, e.g. "final exam" — used in the caption/aria label. */
  what: string;
  /** Optional second marker (e.g. the simulator slider). */
  marker?: number;
}

const W = 300;
const CURVE_H = 90;
const BAR_Y = CURVE_H + 4;
const BAR_H = 26;
const H = BAR_Y + BAR_H + 22;
const x = (score: number) => (Math.min(100, Math.max(0, score)) / 100) * W;

// Bell curve of likely scores sitting on a traffic-light bar of letter grades,
// with a marker at the typical score.
export default function GradeOutlookChart({ outlook, what, marker }: Props) {
  const theme = useTheme();
  const { bands, mean, sd } = outlook;

  const color = (letter: string) =>
    letter === 'A' || letter === 'B' ? theme.palette.success.main
      : letter === 'C' ? theme.palette.warning.main
        : theme.palette.error.main;

  const peak = normalPdf(mean, mean, sd);
  const pts: [number, number][] = [];
  for (let s = 0; s <= 100; s += 1) pts.push([x(s), CURVE_H - (normalPdf(s, mean, sd) / peak) * (CURVE_H - 8)]);
  const line = pts.map(([px, py], i) => `${i ? 'L' : 'M'}${px.toFixed(1)},${py.toFixed(1)}`).join(' ');
  const area = `${line} L${W},${CURVE_H} L0,${CURVE_H} Z`;

  return (
    <Box>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        width="100%"
        role="img"
        aria-label={`Bell curve of likely ${what} scores over letter-grade ranges: ${bands.map((b) => `${b.letter} ${Math.round(b.probability * 100)}%`).join(', ')}`}
        style={{ display: 'block', overflow: 'visible' }}
      >
        <defs>
          <clipPath id="outlook-curve-clip"><path d={area} /></clipPath>
        </defs>
        {/* curve, tinted by the band each slice falls in */}
        <g clipPath="url(#outlook-curve-clip)">
          {bands.map((b) => (
            <rect key={b.letter} x={x(b.from)} y={0} width={x(b.to) - x(b.from)} height={CURVE_H} fill={alpha(color(b.letter), 0.28)} />
          ))}
        </g>
        <path d={line} fill="none" stroke={theme.palette.primary.main} strokeWidth={2} />
        <line x1={0} x2={W} y1={CURVE_H} y2={CURVE_H} stroke={theme.palette.divider} />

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

        {/* typical score */}
        <line x1={x(mean)} x2={x(mean)} y1={4} y2={BAR_Y + BAR_H + 4} stroke={theme.palette.primary.main} strokeWidth={2} />
        <text x={x(mean)} y={BAR_Y + BAR_H + 16} textAnchor="middle" fontSize={11} fontWeight={700} fill={theme.palette.primary.main}>
          {Math.round(mean)}
        </text>
        {marker !== undefined && (
          <line x1={x(marker)} x2={x(marker)} y1={BAR_Y - 6} y2={BAR_Y + BAR_H + 4} stroke={theme.palette.text.primary} strokeWidth={2} strokeDasharray="3 2" />
        )}
      </svg>

      <Box sx={{ display: 'flex', justifyContent: 'center', gap: 2, flexWrap: 'wrap', mt: 0.5 }}>
        {[...bands].reverse().map((b) => (
          <Typography key={b.letter} variant="caption" sx={{ fontWeight: 600 }}>
            <Box component="span" sx={{ color: color(b.letter) }}>{b.letter}</Box>{' '}
            {b.probability < 0.01 ? '<1' : Math.round(b.probability * 100)}%
          </Typography>
        ))}
      </Box>
      <Typography variant="caption" color="text.secondary" sx={{ display: 'block', textAlign: 'center', mt: 0.5 }}>
        Bell curve = how likely each {what} score is, based on your past scores (centered on {Math.round(mean)}%). Bar = the letter grade you&apos;d finish with.
      </Typography>
    </Box>
  );
}
