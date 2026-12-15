'use client';
import { useEffect, useState, useMemo } from 'react';
import Dialog from '@mui/material/Dialog';
import DialogTitle from '@mui/material/DialogTitle';
import DialogContent from '@mui/material/DialogContent';
import DialogActions from '@mui/material/DialogActions';
import Button from '@mui/material/Button';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import Slider from '@mui/material/Slider';
import Chip from '@mui/material/Chip';
import Alert from '@mui/material/Alert';
import TextField from '@mui/material/TextField';
import { alpha, useTheme } from '@mui/material/styles';
import { predictGradeChange, categoryIsWeighted } from '@/lib/gradeEngine';
import { gradeColor, homeworkPercent, isExtraCreditItem, extraCreditPoints } from '@/lib/grades';
import type { SchoolClass, Homework } from '@/types';
import { useEnterConfirm } from '@/lib/hooks';
import GradeOutlookChart from '@/components/GradeOutlookChart';
import { baseLetter, buildOutlook, fitScoreModel, isQuizOrTest, quizTestScores } from '@/lib/gradeOutlook';

interface Props {
  open: boolean;
  onClose: () => void;
  cls: SchoolClass;
  homework: Homework[]; // every assignment in this class — needed to recompute the class grade
  assignment: Homework | null;
  /** Grade Sandbox only: puts the tried score on the assignment as a pretend grade. */
  onApply?: (value: number) => void;
}

function GradeBox({ label, value, color, emphasized }: { label: string; value?: number; color: string; emphasized?: boolean }) {
  return (
    <Box
      sx={{
        flex: 1,
        textAlign: 'center',
        py: 1.5,
        px: 1,
        borderRadius: 2,
        border: '1px solid',
        borderColor: emphasized ? color : 'divider',
        bgcolor: emphasized ? alpha(color, 0.08) : 'transparent',
      }}
    >
      <Typography variant="caption" color="text.secondary" sx={{ fontWeight: 600, textTransform: 'uppercase', letterSpacing: 0.5 }}>
        {label}
      </Typography>
      {value !== undefined ? (
        <>
          <Typography sx={{ color, fontWeight: 600, fontSize: { xs: '1.6rem', sm: '2rem' }, lineHeight: 1.2 }}>
            {value.toFixed(1)}%
          </Typography>
          <Typography variant="body2" sx={{ color, fontWeight: 600 }}>{baseLetter(value)}</Typography>
        </>
      ) : (
        <Typography sx={{ fontSize: '2rem' }} color="text.disabled">—</Typography>
      )}
    </Box>
  );
}

// Opens from clicking an assignment on the Grade Detail page: drag the slider
// to "what if I scored X% on this?" and see the class grade before vs. after.
export default function AssignmentGradeSimulatorDialog({ open, onClose, cls, homework, assignment, onApply }: Props) {
  const theme = useTheme();
  const isEc = !!assignment && isExtraCreditItem(assignment);
  const currentEcPoints = assignment ? extraCreditPoints(assignment.score) : null;
  const currentPct = assignment && !isEc ? homeworkPercent(assignment) : null;
  // For an extra-credit item (0 points possible) this is POINTS earned, not a percent.
  const [percent, setPercent] = useState(85);
  const testScores = useMemo(() => quizTestScores(homework, assignment?.id), [homework, assignment?.id]);
  const isTest = isQuizOrTest(assignment?.category);
  const ecMax = Math.max(10, Math.ceil((currentEcPoints ?? 0) * 2 / 5) * 5);

  useEffect(() => {
    // Unscored item: start at the typical quiz/test score (tests) or the class grade, not a made-up 85.
    const typical = isTest ? fitScoreModel(testScores)?.mean : undefined;
    if (open) setPercent(isEc ? (currentEcPoints ?? 5) : Math.min(100, Math.max(0, Math.round(currentPct ?? typical ?? cls.gradePercent ?? 85))));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, assignment?.id]);

  const weights = useMemo(() => cls.categoryWeights ?? {}, [cls.categoryWeights]);

  const prediction = useMemo(() => {
    if (!assignment) return null;
    return predictGradeChange(homework, weights, assignment.id, percent, cls.gradePercent ?? null);
  }, [homework, weights, assignment, percent, cls.gradePercent]);

  // Chance of each letter — only when this is itself a quiz/test, and only from
  // the student's OTHER graded quizzes and tests.
  const outlook = useMemo(() => {
    if (!assignment) return null;
    const model = isTest ? fitScoreModel(testScores) : null;
    return buildOutlook(
      (score) => predictGradeChange(homework, weights, assignment.id, score, cls.gradePercent ?? null).newGrade,
      model,
      currentPct ?? cls.gradePercent ?? 85,
    );
  }, [homework, weights, assignment, cls.gradePercent, isTest, testScores, currentPct]);

  const countsTowardGrade = !assignment || Object.keys(weights).length === 0 || categoryIsWeighted(assignment.category, weights);

  const oldGrade = prediction?.oldGrade;
  const newGrade = prediction?.newGrade;
  const delta = oldGrade !== undefined && newGrade !== undefined ? newGrade - oldGrade : undefined;
  const newColor = gradeColor(newGrade, theme);
  const oldColor = gradeColor(oldGrade, theme);

  return (
    <Dialog open={open} onClose={onClose} onKeyDown={useEnterConfirm(open, onClose)} maxWidth="xs" fullWidth>
      <DialogTitle sx={{ pb: 0.5 }}>
        What if I score…?
        {assignment && (
          <Typography variant="body2" color="text.secondary" sx={{ fontWeight: 400, mt: 0.25 }}>
            {assignment.title}
            {assignment.category ? ` · ${assignment.category}` : ''}
          </Typography>
        )}
      </DialogTitle>
      <DialogContent>
        {isEc ? (
          <>
            <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
              {currentEcPoints != null
                ? `This is extra credit (out of 0 points). You currently have ${currentEcPoints} point${currentEcPoints === 1 ? '' : 's'} on it.`
                : "This is extra credit (out of 0 points) and isn't scored yet."}
              {' '}Every point you earn is added to your points earned without adding to the points possible, so it can only raise your {cls.name} grade. Choose how many points to try.
            </Typography>
            <Box sx={{ textAlign: 'center', mb: 0.5 }}>
              <Typography variant="caption" color="text.secondary">Points earned on this assignment</Typography>
              <Typography sx={{ fontSize: '2.25rem', fontWeight: 600, lineHeight: 1.1 }}>{percent} <Typography component="span" color="text.secondary" sx={{ fontSize: '1rem' }}>/ 0</Typography></Typography>
            </Box>
            <Box sx={{ px: 1.5 }}>
              <Slider
                value={Math.min(percent, ecMax)}
                onChange={(_, v) => setPercent(v as number)}
                min={0}
                max={ecMax}
                step={0.5}
                marks={[{ value: 0, label: '0' }, { value: ecMax / 2, label: String(ecMax / 2) }, { value: ecMax, label: String(ecMax) }]}
                valueLabelDisplay="off"
                aria-label="Simulated extra credit points earned"
              />
            </Box>
            <Box sx={{ display: 'flex', justifyContent: 'center', mt: 1 }}>
              <TextField
                size="small"
                label="Points"
                value={percent}
                onChange={(e) => {
                  const n = Number(e.target.value);
                  if (e.target.value.trim() !== '' && Number.isFinite(n) && n >= 0 && n <= 1000) setPercent(n);
                }}
                slotProps={{ htmlInput: { inputMode: 'decimal', 'aria-label': 'Extra credit points earned', style: { textAlign: 'center', width: 70 } } }}
              />
            </Box>
          </>
        ) : (
          <>
        <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
          {currentPct != null
            ? `You currently have ${currentPct.toFixed(1)}% on this assignment. Drag the slider to try a different score and see what it would do to your ${cls.name} grade.`
            : `This assignment isn't graded yet. Drag the slider to guess your score and see what it would do to your ${cls.name} grade.`}
        </Typography>

        <Box sx={{ textAlign: 'center', mb: 0.5 }}>
          <Typography variant="caption" color="text.secondary">Score on this assignment</Typography>
          <Typography sx={{ fontSize: '2.25rem', fontWeight: 600, lineHeight: 1.1 }}>{percent}%</Typography>
        </Box>
        <Box sx={{ px: 1.5 }}>
          <Slider
            value={percent}
            onChange={(_, v) => setPercent(v as number)}
            min={0}
            max={100}
            step={1}
            marks={[{ value: 0, label: '0%' }, { value: 50, label: '50%' }, { value: 100, label: '100%' }]}
            valueLabelDisplay="off"
            aria-label="Simulated score on this assignment"
          />
        </Box>

          </>
        )}

        <Box sx={{ display: 'flex', alignItems: 'stretch', gap: 1, mt: 2 }}>
          <GradeBox label="Grade now" value={oldGrade} color={oldColor} />
          <Typography variant="h5" color="text.disabled" sx={{ alignSelf: 'center' }}>→</Typography>
          <GradeBox label="Predicted" value={newGrade} color={newColor} emphasized />
        </Box>

        {delta !== undefined && (
          <Box sx={{ textAlign: 'center', mt: 1.5 }}>
            <Chip
              label={
                Math.abs(delta) < 0.05
                  ? 'No change to your grade'
                  : `${delta > 0 ? '+' : ''}${delta.toFixed(1)} points ${delta > 0 ? 'higher' : 'lower'}`
              }
              color={delta > 0.05 ? 'success' : delta < -0.05 ? 'error' : 'default'}
              size="small"
            />
          </Box>
        )}

        {outlook && !isEc && (
          <Box sx={{ mt: 2 }}>
            <Typography variant="caption" color="text.secondary" sx={{ fontWeight: 600, textTransform: 'uppercase', letterSpacing: 0.5 }}>
              Class grade outlook
            </Typography>
            <GradeOutlookChart
              outlook={outlook}
              what="assignment"
              marker={percent}
              sampleCount={testScores.length}
              noProbabilityReason={isTest ? undefined : 'No probability shown: it is calculated from your graded quizzes and tests, and this assignment is not a quiz or test.'}
            />
          </Box>
        )}

        {!countsTowardGrade && (
          <Alert severity="warning" variant="outlined" sx={{ mt: 2, fontSize: '0.8rem' }}>
            This assignment&apos;s category{assignment?.category ? ` (“${assignment.category}”)` : ''} isn&apos;t in {cls.name}&apos;s grade weights, so it can&apos;t change the weighted grade here. Edit the weights in the class editor if that&apos;s wrong.
          </Alert>
        )}
        {prediction?.modelGap !== undefined && Math.abs(prediction.modelGap) > 1.5 && (
          <Alert severity="warning" variant="outlined" sx={{ mt: 2, fontSize: '0.8rem' }}>
            Our own calculation is {Math.abs(prediction.modelGap).toFixed(1)} points {prediction.modelGap > 0 ? 'above' : 'below'} PowerSchool&apos;s grade for this class (the teacher may weight items in ways PowerSchool doesn&apos;t show), so treat the predicted change as approximate.
          </Alert>
        )}
        <Alert severity="info" variant="outlined" sx={{ mt: 2, fontSize: '0.8rem' }}>
          {prediction?.method === 'weighted'
            ? `Estimated from your class's grade categories and weights (${Object.entries(weights).map(([k, v]) => `${k} ${v}%`).join(', ')}), counting points earned ÷ points possible within each category. "Grade now" is your PowerSchool grade.`
            : "This class doesn't use category weights, so it's graded on total points — a 100-point test moves your grade more than a 5-point worksheet. This is an estimate of that calculation; 'Grade now' is your PowerSchool grade."
          }
        </Alert>
      </DialogContent>
      <DialogActions>
        {onApply && (
          <Button variant="contained" onClick={() => { onApply(percent); onClose(); }}>
            Use this {isEc ? 'point total' : 'score'} in sandbox
          </Button>
        )}
        <Button onClick={onClose}>Close</Button>
      </DialogActions>
    </Dialog>
  );
}
