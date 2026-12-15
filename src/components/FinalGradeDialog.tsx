'use client';
import { useEffect, useMemo, useState } from 'react';
import Dialog from '@mui/material/Dialog';
import DialogTitle from '@mui/material/DialogTitle';
import DialogContent from '@mui/material/DialogContent';
import DialogActions from '@mui/material/DialogActions';
import Button from '@mui/material/Button';
import TextField from '@mui/material/TextField';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import Stack from '@mui/material/Stack';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';
import Alert from '@mui/material/Alert';
import Slider from '@mui/material/Slider';
import GradingIcon from '@mui/icons-material/Grading';
import { useEnterConfirm } from '@/lib/hooks';
import GradeOutlookChart from '@/components/GradeOutlookChart';
import { baseLetter, buildOutlook, fitScoreModel, quizTestScores } from '@/lib/gradeOutlook';
import type { Homework } from '@/types';

interface Props {
  open: boolean;
  onClose: () => void;
  currentGrade: number | null;
  className?: string;
  /** This class's assignments — the graded quizzes and tests among them are what the probability is based on. */
  homework?: Homework[];
}

// Whole letters only: an A- is just an A (A+/A/A- all merge, likewise B, C, D).
const TARGETS = [
  { label: 'A', min: 90 },
  { label: 'B', min: 80 },
  { label: 'C', min: 70 },
  { label: 'D', min: 60 },
];

function neededScore(currentGrade: number, finalWeightPct: number, targetPct: number): number {
  const w = finalWeightPct / 100;
  return (targetPct - (1 - w) * currentGrade) / w;
}

/** Round UP to one decimal, so the score shown really does earn the grade. */
const ceil1 = (n: number) => Math.ceil(n * 10 - 1e-9) / 10;

export default function FinalGradeDialog({ open, onClose, currentGrade, className, homework }: Props) {
  const [finalWeight, setFinalWeight] = useState('20');
  const [finalScore, setFinalScore] = useState(85);

  const weight = parseFloat(finalWeight);
  const validWeight = Number.isFinite(weight) && weight >= 1 && weight <= 100;
  const hasGrade = currentGrade != null;
  const projected = hasGrade && validWeight ? (1 - weight / 100) * currentGrade! + (weight / 100) * finalScore : null;

  const testScores = useMemo(() => quizTestScores(homework ?? []), [homework]);
  // Start the slider at the typical quiz/test score (or the current grade) rather than a fixed number.
  const startScore = Math.round(fitScoreModel(testScores)?.mean ?? currentGrade ?? 85);
  useEffect(() => {
    if (open) setFinalScore(Math.min(100, Math.max(0, startScore)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  const outlook = useMemo(() => {
    if (currentGrade == null || !validWeight) return null;
    const w = weight / 100;
    return buildOutlook((score) => (1 - w) * currentGrade + w * score, fitScoreModel(testScores), currentGrade);
  }, [currentGrade, validWeight, weight, testScores]);

  return (
    <Dialog open={open} onClose={onClose} onKeyDown={useEnterConfirm(open, onClose)} maxWidth="xs" fullWidth>
      <DialogTitle sx={{ display: 'flex', alignItems: 'center', gap: 1, pb: 1 }}>
        <GradingIcon color="primary" fontSize="small" />
        Final Grade Calculator
        {className && (
          <Typography variant="body2" color="text.secondary" sx={{ ml: 0.5 }}>
            — {className}
          </Typography>
        )}
      </DialogTitle>
      <DialogContent>
        <Stack spacing={2.5}>
          <Typography variant="body2" color="text.secondary">
            Enter the weight of your final exam to see what score you need to reach each letter grade.
          </Typography>

          {!hasGrade && (
            <Alert severity="info" sx={{ fontSize: '0.85rem' }}>
              No current grade recorded for this class.
            </Alert>
          )}

          {/* direction stacks to column below sm, and the field's fixed 170px
              width becomes 100% there too — at 360px, "flex:1" for the grade
              box was left with only ~60px next to a fixed 170px field, too
              narrow for its own "87.3%" text. */}
          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2} sx={{ alignItems: { xs: 'stretch', sm: 'flex-start' } }}>
            <Box sx={{ flex: 1 }}>
              <Typography variant="caption" color="text.secondary" sx={{ fontWeight: 600, textTransform: 'uppercase', letterSpacing: 0.5 }}>
                Current Grade
              </Typography>
              <Typography variant="h5" sx={{ fontWeight: 500, mt: 0.25 }}>
                {hasGrade ? `${currentGrade!.toFixed(1)}%` : '—'}
              </Typography>
            </Box>
            <TextField
              label="Final Exam Weight"
              value={finalWeight}
              onChange={(e) => setFinalWeight(e.target.value.replace(/[^0-9.]/g, ''))}
              size="small"
              error={finalWeight !== '' && !validWeight}
              slotProps={{ htmlInput: { inputMode: 'decimal' } }}
              sx={{ width: { xs: '100%', sm: 170 } }}
              helperText={finalWeight !== '' && !validWeight ? 'Enter 1–100' : 'Percent of total grade'}
            />
          </Stack>

          {outlook && (
            <Box>
              <Typography variant="caption" color="text.secondary" sx={{ fontWeight: 600, textTransform: 'uppercase', letterSpacing: 0.5 }}>
                Final Grade Outlook
              </Typography>
              <GradeOutlookChart outlook={outlook} what="final exam" sampleCount={testScores.length} marker={finalScore} />
            </Box>
          )}

          {projected != null && (
            <Box>
              <Typography variant="caption" color="text.secondary" sx={{ fontWeight: 600, textTransform: 'uppercase', letterSpacing: 0.5 }}>
                If I score on the final
              </Typography>
              <Box sx={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 1, flexWrap: 'wrap' }}>
                <Typography variant="h5" sx={{ fontWeight: 500 }}>{finalScore}%</Typography>
                <Typography variant="body1" sx={{ fontWeight: 600 }}>
                  Final grade: {projected.toFixed(1)}% ({baseLetter(projected)})
                </Typography>
              </Box>
              <Slider
                value={finalScore}
                onChange={(_, v) => setFinalScore(v as number)}
                min={0}
                max={100}
                step={1}
                // The bubble above the thumb shows the resulting class grade, not the exam score.
                valueLabelDisplay="on"
                valueLabelFormat={() => `${projected.toFixed(1)}% ${baseLetter(projected)}`}
                aria-label="Final exam score"
                sx={{ mx: 1, mt: 4, width: 'calc(100% - 16px)', '& .MuiSlider-valueLabel': { borderRadius: 1, fontWeight: 600, whiteSpace: 'nowrap' } }}
              />
            </Box>
          )}

          {hasGrade && validWeight && (
            <Box>
              <Typography variant="caption" color="text.secondary" sx={{ fontWeight: 600, textTransform: 'uppercase', letterSpacing: 0.5 }}>
                Scores Needed on Final
              </Typography>
              <Table size="small" sx={{ mt: 0.75 }}>
                <TableHead>
                  <TableRow>
                    <TableCell sx={{ fontWeight: 600, py: 0.75 }}>Grade</TableCell>
                    <TableCell sx={{ fontWeight: 600, py: 0.75 }}>Threshold</TableCell>
                    <TableCell sx={{ fontWeight: 600, py: 0.75 }}>Need</TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {TARGETS.map(({ label, min }) => {
                    const needed = neededScore(currentGrade!, weight, min);
                    const alreadyHave = needed <= 0;
                    const achievable = ceil1(needed) <= 100;
                    return (
                      <TableRow key={label} sx={{ '&:last-child td': { border: 0 } }}>
                        <TableCell sx={{ fontWeight: 600, py: 0.75 }}>{label}</TableCell>
                        <TableCell sx={{ py: 0.75, color: 'text.secondary' }}>{min}%</TableCell>
                        <TableCell
                          sx={{
                            py: 0.75,
                            fontWeight: 600,
                            color: alreadyHave
                              ? 'success.main'
                              : achievable
                                ? 'text.primary'
                                : 'error.main',
                          }}
                        >
                          {alreadyHave
                            ? 'Already secured'
                            : achievable
                              ? `${ceil1(needed).toFixed(1)}%`
                              : 'Not possible'}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
              <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 1 }}>
                Assumes the final is worth {weight}% and the remaining {parseFloat((100 - weight).toFixed(1))}% is already locked in at {currentGrade!.toFixed(1)}%.
              </Typography>
            </Box>
          )}
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Close</Button>
      </DialogActions>
    </Dialog>
  );
}
