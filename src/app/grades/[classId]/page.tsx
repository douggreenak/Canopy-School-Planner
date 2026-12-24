'use client';
// ============================================================
// Grade Detail — a single class's full gradebook.
// Layout (top → bottom):
//   1. Breadcrumb + Sync
//   2. Class header card with grade + progress bar
//   3. Stat strip (graded / missing / late / ungraded / upcoming)
//   4. Category breakdown — click a card to filter the table by category
//   5. Quick-filter chips + search + sort toggle
//   6. Assignments table — grouped by time bucket when sorted by due-desc,
//      flagged rows tinted, smart relative due labels
// ============================================================
import { use, useMemo, useState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import dayjs from 'dayjs';
import dynamic from 'next/dynamic';
// Both only needed once their respective button is clicked — deferred to
// their own chunks. Both are mounted unconditionally below (open={...}, to
// preserve MUI's close transition), so ssr:false is what actually keeps
// them out of the hydration-critical path — default ssr:true would still
// ship them on load.
const WhatIfDialog = dynamic(() => import('@/components/WhatIfDialog'), { ssr: false });
const TargetGrade = dynamic(() => import('@/components/TargetGrade'), { ssr: false });
const FinalGradeDialog = dynamic(() => import('@/components/FinalGradeDialog'), { ssr: false });
const AssignmentGradeSimulatorDialog = dynamic(() => import('@/components/AssignmentGradeSimulatorDialog'), { ssr: false });
import { attendanceText } from '@/lib/attendance';
import { mostImpactfulAssignment, applyOverrides, overrideKey, projectGrade, pooledPercent, pointsPossible } from '@/lib/gradeEngine';
import { useGradeSandbox } from '@/lib/useGradeSandbox';
import Dialog from '@mui/material/Dialog';
import DialogTitle from '@mui/material/DialogTitle';
import DialogContent from '@mui/material/DialogContent';
import DialogActions from '@mui/material/DialogActions';
import ScienceIcon from '@mui/icons-material/Science';
import RestartAltIcon from '@mui/icons-material/RestartAlt';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import Card from '@mui/material/Card';
import CardActionArea from '@mui/material/CardActionArea';
import CardContent from '@mui/material/CardContent';
import Button from '@mui/material/Button';
import IconButton from '@mui/material/IconButton';
import Chip from '@mui/material/Chip';
import Stack from '@mui/material/Stack';
import Grid from '@mui/material/Grid';
import Alert from '@mui/material/Alert';
import Snackbar from '@mui/material/Snackbar';
import CircularProgress from '@mui/material/CircularProgress';
import LinearProgress from '@mui/material/LinearProgress';
import Skeleton from '@mui/material/Skeleton';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import TextField from '@mui/material/TextField';
import InputAdornment from '@mui/material/InputAdornment';
import Divider from '@mui/material/Divider';
import Tooltip from '@mui/material/Tooltip';
import { alpha, useTheme, type Theme } from '@mui/material/styles';
import ArrowBackIcon from '@mui/icons-material/ArrowBack';
import SyncIcon from '@mui/icons-material/Sync';
import CalculateIcon from '@mui/icons-material/Calculate';
import GradingIcon from '@mui/icons-material/Grading';
import TrendingUpIcon from '@mui/icons-material/TrendingUp';
import TrendingDownIcon from '@mui/icons-material/TrendingDown';
import SearchIcon from '@mui/icons-material/Search';
import SchoolIcon from '@mui/icons-material/School';
import EmailIcon from '@mui/icons-material/Email';
import RoomIcon from '@mui/icons-material/Room';
import ScheduleIcon from '@mui/icons-material/Schedule';
import WarningAmberIcon from '@mui/icons-material/WarningAmber';
import ErrorOutlineIcon from '@mui/icons-material/ErrorOutlined';
import HelpOutlineIcon from '@mui/icons-material/HelpOutlined';
import CheckCircleOutlineIcon from '@mui/icons-material/CheckCircleOutlined';
import EventIcon from '@mui/icons-material/Event';
import ChatBubbleOutlineIcon from '@mui/icons-material/ChatBubbleOutlined';
import { useClasses, useHomework, useGradeHistory, useSyncLog } from '@/lib/hooks';
import { syncPowerSchoolAndWait, waitForPowerSchoolSync } from '@/lib/powerschoolClient';
import { fetchPowerSchoolStatusNow } from '@/lib/powerschoolStatusStore';
import SyncReminderDialog from '@/components/SyncReminderDialog';
import {
  gradeColor,
  letterFromPercent,
  flagSeverity,
  homeworkPercent,
  isExtraCreditItem,
  extraCreditPoints,
  statusCounts,
  relativeDueLabel,
  fullDueLabel,
  isMissing,
  isLate,
  isUngraded,
  isUpcoming,
  isGraded,
  timeBucket,
  TIME_BUCKET_ORDER,
  gradeVelocity,
  type TimeBucket,
} from '@/lib/grades';
import type { Homework } from '@/types';

// ---- Quick filter mode for the assignments table ----
// Five orthogonal lenses on the same data. "all" is the default; the others
// narrow the table to a subset that needs attention.
type FilterMode = 'all' | 'missing' | 'late' | 'ungraded' | 'upcoming' | 'graded';

export default function GradeDetailPage({ params }: { params: Promise<{ classId: string }> }) {
  const { classId } = use(params);
  const theme = useTheme();
  const router = useRouter();
  const { data: classes, loading: loadingClasses, refetch: refetchClasses } = useClasses();
  const { data: homework, loading: loadingHomework, refetch: refetchHomework } = useHomework();
  const [syncing, setSyncing] = useState(false);
  const [syncReminderOpen, setSyncReminderOpen] = useState(false);
  const [snackbar, setSnackbar] = useState<{ open: boolean; message: string; severity: 'success' | 'error' | 'info' }>({ open: false, message: '', severity: 'info' });
  const [query, setQuery] = useState('');
  // A search result links here with the assignment's name.
  useEffect(() => {
    const q = new URLSearchParams(window.location.search).get('q');
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the URL is only readable after mount
    if (q) setQuery(q);
  }, []);
  const [sortMode, setSortMode] = useState<'due-desc' | 'due-asc' | 'category'>('due-desc');
  const [filterMode, setFilterMode] = useState<FilterMode>('all');
  const [categoryFilter, setCategoryFilter] = useState<string | null>(null);
  const [whatIfOpen, setWhatIfOpen] = useState(false);
  const [finalCalcOpen, setFinalCalcOpen] = useState(false);
  const [simAssignment, setSimAssignment] = useState<Homework | null>(null);

  const { data: gradeHistory } = useGradeHistory(classId);
  const { data: syncLog } = useSyncLog(classId, 50);

  const cls = useMemo(() => (classes || []).find((c) => c.id === classId), [classes, classId]);

  const velocity = useMemo(() => gradeVelocity(gradeHistory ?? []), [gradeHistory]);

  const classHomework: Homework[] = useMemo(() => {
    if (!cls) return [];
    return (homework || []).filter((h) => h.classId === cls.id);
  }, [homework, cls]);

  // ---- Grade Sandbox: pretend grades layered over the real ones ----
  const sandbox = useGradeSandbox(classId);
  const [resetConfirmOpen, setResetConfirmOpen] = useState(false);
  const sandboxOn = sandbox.on;
  // What the page shows: the real assignments, or — in the sandbox — with pretend scores applied.
  const shownHomework: Homework[] = useMemo(
    () => (sandboxOn ? applyOverrides(classHomework, sandbox.overrides) : classHomework),
    [sandboxOn, classHomework, sandbox.overrides],
  );
  const pretendCount = useMemo(
    () => classHomework.filter((h) => sandbox.overrides[overrideKey(h)] !== undefined).length,
    [classHomework, sandbox.overrides],
  );
  const projection = useMemo(() => {
    if (!cls || !sandboxOn) return null;
    return projectGrade(classHomework, shownHomework, cls.categoryWeights ?? {}, cls.gradePercent ?? null);
  }, [cls, sandboxOn, classHomework, shownHomework]);
  const pretendGrade = projection?.newGrade;
  const realById = useMemo(() => new Map(classHomework.map((h) => [h.id, h])), [classHomework]);

  // Most-impactful assignment: reconstruct "before" state from sync log score_changed entries.
  const impactfulChange = useMemo(() => {
    if (!cls || !syncLog || classHomework.length === 0) return null;
    const weights = cls.categoryWeights ?? {}; // empty = points-based class
    const before: Homework[] = classHomework.map((hw) => {
      const change = (syncLog ?? []).find(
        (e) => e.entityId === hw.id && e.changeType === 'score_changed',
      );
      if (!change) return hw;
      const match = change.detail.match(/^([\d.]+)%/);
      // No number before the arrow means it was ungraded last sync ("— → 85%"),
      // i.e. a newly graded assignment — often the biggest driver of all.
      return match ? { ...hw, scorePercent: parseFloat(match[1]) } : { ...hw, scorePercent: undefined };
    });
    return mostImpactfulAssignment(classHomework, before, weights);
  }, [classHomework, syncLog, cls]);

  // Counts powering the stat strip and the badge counts on the filter chips.
  const stats = useMemo(() => statusCounts(shownHomework), [shownHomework]);

  // Category breakdown. The average is points-weighted (total earned ÷ total
  // possible), the same way the class grade itself is computed.
  const categoryStats = useMemo(() => {
    const byCategory = new Map<string, Homework[]>();
    shownHomework.forEach((h) => {
      const cat = h.category || 'Other';
      byCategory.set(cat, [...(byCategory.get(cat) ?? []), h]);
    });
    return Array.from(byCategory.entries()).map(([name, items]) => ({
      name,
      count: items.length,
      graded: items.filter((h) => homeworkPercent(h) != null || extraCreditPoints(h.score) !== null).length,
      avg: pooledPercent(items)?.percent ?? null,
    })).sort((a, b) => b.count - a.count);
  }, [shownHomework]);

  // Filter + sort the assignments list. Order of operations:
  //   1) text query (title or category)
  //   2) status filter chip (missing / late / ungraded / upcoming / graded)
  //   3) category filter (set by clicking a category card)
  //   4) sort
  const filteredSorted = useMemo(() => {
    const q = query.trim().toLowerCase();
    let list = shownHomework.filter((h) =>
      !q || h.title.toLowerCase().includes(q) || (h.category || '').toLowerCase().includes(q)
    );
    if (filterMode !== 'all') {
      list = list.filter((h) => {
        if (filterMode === 'missing') return isMissing(h);
        if (filterMode === 'late') return isLate(h);
        if (filterMode === 'ungraded') return isUngraded(h);
        if (filterMode === 'upcoming') return isUpcoming(h);
        if (filterMode === 'graded') return isGraded(h);
        return true;
      });
    }
    if (categoryFilter) {
      list = list.filter((h) => (h.category || 'Other') === categoryFilter);
    }
    list = [...list].sort((a, b) => {
      if (sortMode === 'category') {
        const ca = (a.category || 'zzz').toLowerCase();
        const cb = (b.category || 'zzz').toLowerCase();
        if (ca !== cb) return ca.localeCompare(cb);
      }
      const ad = dayjs(a.dueDate).valueOf() || 0;
      const bd = dayjs(b.dueDate).valueOf() || 0;
      return sortMode === 'due-asc' ? ad - bd : bd - ad;
    });
    return list;
  }, [shownHomework, query, sortMode, filterMode, categoryFilter]);

  // When sorted by due-desc we group rows into time buckets ("Upcoming",
  // "This Week", "Last Week"…) for a calendar-like read. For other sort
  // orders this returns a single bucket so the table renders flat.
  const groupedRows = useMemo(() => {
    if (sortMode !== 'due-desc') {
      return [{ bucket: 'all' as const, items: filteredSorted }];
    }
    const groups = new Map<TimeBucket, Homework[]>();
    for (const h of filteredSorted) {
      const b = timeBucket(h.dueDate);
      const arr = groups.get(b) || [];
      arr.push(h);
      groups.set(b, arr);
    }
    return TIME_BUCKET_ORDER
      .filter((b) => groups.has(b))
      .map((bucket) => ({ bucket, items: groups.get(bucket)! }));
  }, [filteredSorted, sortMode]);

  // Kicks off the sync (returns almost instantly — the real scrape runs
  // server-side via after(), surviving a tab close) and polls for the
  // result. See src/lib/powerschoolClient.ts.
  const handleSyncOutcome = (data: Awaited<ReturnType<typeof syncPowerSchoolAndWait>>) => {
    if (data.status === 'success') {
      setSnackbar({ open: true, message: 'Grades synced.', severity: 'success' });
      refetchClasses();
      refetchHomework();
    } else if (data.status === 'error') {
      setSnackbar({
        open: true,
        message: data.error?.includes('Missing PowerSchool credentials')
          ? 'Save your PowerSchool login in Settings first.'
          : data.error || 'Sync failed.',
        severity: 'error',
      });
    } else {
      setSnackbar({ open: true, message: 'Still syncing in the background — check back in a bit.', severity: 'info' });
    }
  };

  const syncNow = async () => {
    setSyncing(true);
    try {
      const data = await syncPowerSchoolAndWait();
      handleSyncOutcome(data);
    } catch (e) {
      setSnackbar({ open: true, message: `Sync error: ${(e as Error).message}`, severity: 'error' });
    }
    setSyncing(false);
  };

  // Resume showing "syncing" if one's already running (started from Grades,
  // Settings, or a scheduled sync) instead of assuming idle on mount.
  useEffect(() => {
    let cancelled = false;
    fetchPowerSchoolStatusNow().then(async (status) => {
      if (cancelled || status.status !== 'running') return;
      setSyncing(true);
      try {
        const data = await waitForPowerSchoolSync();
        if (!cancelled) handleSyncOutcome(data);
      } catch {
        // swallow — the global status bubble still reflects reality even if this resume attempt fails
      }
      if (!cancelled) setSyncing(false);
    });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const loading = loadingClasses || loadingHomework;
  // In the sandbox the big number is the pretend grade (with the real one shown beside it).
  const displayPercent = sandboxOn && pretendGrade != null ? pretendGrade : cls?.gradePercent;
  const color = cls ? gradeColor(displayPercent, theme) : theme.palette.text.disabled;

  if (loading && !cls) return (
    <Box>
      <Button startIcon={<ArrowBackIcon />} onClick={() => router.push('/grades')} sx={{ mb: 2 }}>
        Back to Grades
      </Button>
      <Skeleton variant="rounded" height={140} sx={{ mb: 2 }} />
      <Skeleton variant="rounded" height={80} sx={{ mb: 2 }} />
      <Skeleton variant="rounded" height={320} />
    </Box>
  );

  if (!loading && !cls) {
    return (
      <Box>
        <Button startIcon={<ArrowBackIcon />} onClick={() => router.push('/grades')} sx={{ mb: 2 }}>
          Back to Grades
        </Button>
        <Card>
          <CardContent sx={{ textAlign: 'center', py: 6 }}>
            <SchoolIcon sx={{ fontSize: 64, color: 'text.disabled', mb: 2 }} />
            <Typography variant="h6" gutterBottom>Class not found</Typography>
            <Typography variant="body2" color="text.secondary">
              This class may have been removed. Return to the Grades page to pick another.
            </Typography>
          </CardContent>
        </Card>
      </Box>
    );
  }

  if (!cls) return null;

  // Whether the user is currently filtering. Drives a small "X active filters
  // · Clear" affordance above the table.
  const hasActiveFilter = filterMode !== 'all' || categoryFilter !== null || query.trim() !== '';

  return (
    <Box>
      {/* ===== Top nav =====
          Two independent flex rows so it can go side-by-side on desktop
          (breadcrumb flex:1, buttons pinned right) or stack on mobile
          (breadcrumb row, then a wrapping button row) without either
          overflowing a phone-width viewport. */}
      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} sx={{ mb: 2, alignItems: { xs: 'stretch', sm: 'center' } }}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flex: 1, minWidth: 0 }}>
          <IconButton onClick={() => router.push('/grades')} aria-label="Back to grades" sx={{ minWidth: 44, minHeight: 44, flexShrink: 0 }}>
            <ArrowBackIcon />
          </IconButton>
          <Typography
            variant="body2"
            color="text.secondary"
            sx={{ cursor: 'pointer', flexShrink: 0, '@media (hover: hover) and (pointer: fine)': { '&:hover': { textDecoration: 'underline' } } }}
            onClick={() => router.push('/grades')}
          >
            Grades
          </Typography>
          <Typography variant="body2" color="text.disabled" sx={{ flexShrink: 0 }}>/</Typography>
          <Tooltip title={cls.name} placement="bottom">
            <Typography variant="body2" sx={{ fontWeight: 500, minWidth: 0, flex: 1 }} noWrap>{cls.name}</Typography>
          </Tooltip>
        </Box>
        <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap', justifyContent: { xs: 'flex-start', sm: 'flex-end' } }}>
          {/* Grade Sandbox — pretend grades on every assignment. Off by default. */}
          <Tooltip title="Edit what you got on each assignment to see what your grade could have been. Nothing is sent to PowerSchool.">
            <Button
              variant={sandboxOn ? 'contained' : 'outlined'}
              size="small"
              startIcon={<ScienceIcon />}
              onClick={() => (sandboxOn ? sandbox.turnOff() : sandbox.requestOn())}
              aria-pressed={sandboxOn}
              disabled={sandbox.loading}
            >
              Grade Sandbox{sandboxOn ? ': On' : ''}
            </Button>
          </Tooltip>
          {sandboxOn && (
            <Button
              variant="outlined"
              size="small"
              color="warning"
              startIcon={<RestartAltIcon />}
              onClick={() => (pretendCount > 0 ? setResetConfirmOpen(true) : undefined)}
              disabled={pretendCount === 0}
            >
              Reset changes
            </Button>
          )}
          {cls?.categoryWeights && Object.keys(cls.categoryWeights).length > 0 && (
            <Button
              variant="outlined"
              size="small"
              startIcon={<CalculateIcon />}
              onClick={() => setWhatIfOpen(true)}
            >
              What if?
            </Button>
          )}
          <Button
            variant="outlined"
            size="small"
            startIcon={<GradingIcon />}
            onClick={() => setFinalCalcOpen(true)}
          >
            Final Calc
          </Button>
          <Button
            variant="outlined"
            size="small"
            startIcon={syncing ? <CircularProgress size={14} color="inherit" /> : <SyncIcon />}
            onClick={() => setSyncReminderOpen(true)}
            disabled={syncing}
          >
            {syncing ? 'Syncing…' : 'Sync'}
          </Button>
        </Box>

        <SyncReminderDialog
          open={syncReminderOpen}
          onClose={() => setSyncReminderOpen(false)}
          onConfirm={syncNow}
        />
      </Stack>

      {/* Weights as PowerSchool reports them (or as edited in the class editor) —
          shown so it's visible whether a class has category weights at all. */}
      {cls && (
        <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 1.5 }}>
          {cls.categoryWeights && Object.keys(cls.categoryWeights).length > 0
            ? `Grade weights: ${Object.entries(cls.categoryWeights).map(([k, v]) => `${k} ${v}%`).join(' · ')}`
            : 'No category weights for this class (graded on total points, or not synced yet — run Sync to check).'}
        </Typography>
      )}

      {cls && attendanceText(cls) && (
        <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5 }}>Attendance in PowerSchool: {attendanceText(cls)}</Typography>
      )}

      {sandboxOn && (
        <Alert
          severity="info"
          icon={<ScienceIcon />}
          sx={{ mb: 2 }}
          action={
            <Typography variant="caption" color="text.secondary" sx={{ alignSelf: 'center', pr: 1, whiteSpace: 'nowrap' }}>
              {sandbox.saveState === 'saving' ? 'Saving…' : sandbox.saveState === 'saved' ? 'Saved' : sandbox.saveState === 'error' ? 'Couldn’t save' : ''}
            </Typography>
          }
        >
          <strong>Grade Sandbox is on.</strong> Type a different score on any assignment below to see what your grade could have been.
          These are pretend grades — they never change PowerSchool or your real grades, and they&apos;re saved so you can come back to them.
          {pretendCount > 0 && ` ${pretendCount} assignment${pretendCount === 1 ? '' : 's'} changed.`}
        </Alert>
      )}

      {/* ===== Class header card =====
          Big grade on the right, identity + meta chips on the left, and a
          full-width progress bar so the grade reads at a glance. */}
      <Card sx={{ mb: 3, overflow: 'hidden' }}>
        <Box sx={{ height: 6, bgcolor: cls.color }} />
        <CardContent>
          <Grid container spacing={2} sx={{ alignItems: 'center' }}>
            <Grid size={{ xs: 12, sm: 8 }}>
              <Typography variant="h1" sx={{ fontSize: '1.75rem', fontWeight: 500, mb: 1 }}>
                {cls.name}
              </Typography>
              <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap', alignItems: 'center' }}>
                {cls.teacher && cls.teacher !== 'TBD' && (
                  // Chip labels never wrap — a raw scraped value that's
                  // actually a full email address needs its own max width so
                  // MUI's built-in label ellipsis can kick in, instead of
                  // rendering as one long non-breaking pill.
                  <Chip icon={<EmailIcon />} label={cls.teacher.replace(/^Email\s+/i, '')} size="small" variant="outlined" sx={{ maxWidth: 220 }} />
                )}
                {cls.room && (
                  <Chip icon={<RoomIcon />} label={`Rm ${cls.room}`} size="small" variant="outlined" />
                )}
                <Chip icon={<ScheduleIcon />} label={`Period ${cls.period}`} size="small" variant="outlined" />
                {cls.source === 'powerschool' && (
                  <Chip label="PowerSchool" size="small" color="primary" variant="outlined" />
                )}
              </Stack>
            </Grid>
            <Grid size={{ xs: 12, sm: 4 }} sx={{ textAlign: { xs: 'left', sm: 'right' } }}>
              {displayPercent != null ? (
                <>
                  <Typography variant="h2" sx={{ fontSize: '3rem', fontWeight: 500, color, lineHeight: 1 }}>
                    {displayPercent.toFixed(1)}%
                  </Typography>
                  <Typography variant="h5" sx={{ color, fontWeight: 500 }}>
                    {sandboxOn ? letterFromPercent(displayPercent) : (cls.grade || letterFromPercent(displayPercent))}
                  </Typography>
                  {sandboxOn && (
                    <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.5 }}>
                      Pretend grade · real grade {cls.gradePercent != null ? `${cls.gradePercent.toFixed(1)}%` : cls.grade || '—'}
                      {cls.gradePercent != null && pretendGrade != null && Math.abs(pretendGrade - cls.gradePercent) >= 0.05
                        ? ` (${pretendGrade - cls.gradePercent > 0 ? '+' : ''}${(pretendGrade - cls.gradePercent).toFixed(1)})`
                        : ''}
                    </Typography>
                  )}
                </>
              ) : cls.grade ? (
                <Typography variant="h2" sx={{ fontSize: '3rem', fontWeight: 500, color, lineHeight: 1 }}>
                  {cls.grade}
                </Typography>
              ) : (
                <Chip label="No grade yet" variant="outlined" />
              )}
            </Grid>
          </Grid>

          {velocity !== null && (
            <Box sx={{ mt: 1 }}>
              <Chip
                icon={velocity > 0 ? <TrendingUpIcon /> : <TrendingDownIcon />}
                label={`${velocity > 0 ? '+' : ''}${velocity.toFixed(1)}% this week`}
                size="small"
                color={velocity > 0 ? 'success' : 'error'}
                variant="outlined"
              />
            </Box>
          )}

          <TargetGrade classId={cls.id} target={cls.targetPercent} grade={cls.gradePercent} onSaved={() => { refetchClasses().catch(() => {}); }}
            homework={classHomework}
            weights={cls.categoryWeights}
          />

          {displayPercent != null && (
            <Box sx={{ mt: 2 }}>
              <LinearProgress
                variant="determinate"
                value={Math.min(100, displayPercent)}
                sx={{
                  height: 10,
                  borderRadius: 5,
                  bgcolor: alpha(color, 0.15),
                  '& .MuiLinearProgress-bar': { bgcolor: color },
                }}
              />
            </Box>
          )}
        </CardContent>
      </Card>

      {/* ===== Stat strip =====
          Same five tiles as the overview, but scoped to this class. Lets the
          student see "do I have anything to fix here?" without scanning the
          full assignments table. The tiles are also implicit shortcuts —
          their values match the filter-chip counts directly below. */}
      <Grid container spacing={1.5} sx={{ mb: 3 }}>
          <Grid size={{ xs: 6, sm: 4, md: 2.4 }}>
            <Card variant="outlined">
              <CardContent sx={{ p: 1.5, '&:last-child': { pb: 1.5 } }}>
                <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
                  <CheckCircleOutlineIcon sx={{ color: 'success.main', fontSize: 22 }} />
                  <Box>
                    <Typography variant="caption" color="text.secondary" sx={{ fontWeight: 600 }}>
                      Graded
                    </Typography>
                    <Typography variant="h5" sx={{ fontWeight: 500, lineHeight: 1.1 }}>
                      {stats.graded}
                      <Typography component="span" variant="caption" color="text.secondary" sx={{ ml: 0.5 }}>
                        / {stats.total}
                      </Typography>
                    </Typography>
                  </Box>
                </Stack>
              </CardContent>
            </Card>
          </Grid>
          <Grid size={{ xs: 6, sm: 4, md: 2.4 }}>
            <Card
              variant="outlined"
              sx={{
                borderColor: stats.missing > 0 ? alpha(theme.palette.error.main, 0.5) : undefined,
                bgcolor: stats.missing > 0 ? alpha(theme.palette.error.main, 0.06) : undefined,
              }}
            >
              <CardContent sx={{ p: 1.5, '&:last-child': { pb: 1.5 } }}>
                <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
                  <ErrorOutlineIcon sx={{ color: 'error.main', fontSize: 22 }} />
                  <Box>
                    <Typography variant="caption" color="text.secondary" sx={{ fontWeight: 600 }}>
                      Missing
                    </Typography>
                    <Typography variant="h5" sx={{ fontWeight: 500, lineHeight: 1.1, color: stats.missing > 0 ? 'error.main' : 'text.primary' }}>
                      {stats.missing}
                    </Typography>
                  </Box>
                </Stack>
              </CardContent>
            </Card>
          </Grid>
          <Grid size={{ xs: 6, sm: 4, md: 2.4 }}>
            <Card
              variant="outlined"
              sx={{
                borderColor: stats.late > 0 ? alpha(theme.palette.warning.main, 0.5) : undefined,
                bgcolor: stats.late > 0 ? alpha(theme.palette.warning.main, 0.06) : undefined,
              }}
            >
              <CardContent sx={{ p: 1.5, '&:last-child': { pb: 1.5 } }}>
                <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
                  <WarningAmberIcon sx={{ color: 'warning.main', fontSize: 22 }} />
                  <Box>
                    <Typography variant="caption" color="text.secondary" sx={{ fontWeight: 600 }}>
                      Late
                    </Typography>
                    <Typography variant="h5" sx={{ fontWeight: 500, lineHeight: 1.1, color: stats.late > 0 ? 'warning.main' : 'text.primary' }}>
                      {stats.late}
                    </Typography>
                  </Box>
                </Stack>
              </CardContent>
            </Card>
          </Grid>
          <Grid size={{ xs: 6, sm: 6, md: 2.4 }}>
            <Card variant="outlined">
              <CardContent sx={{ p: 1.5, '&:last-child': { pb: 1.5 } }}>
                <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
                  <HelpOutlineIcon sx={{ color: 'text.secondary', fontSize: 22 }} />
                  <Box>
                    <Typography variant="caption" color="text.secondary" sx={{ fontWeight: 600 }}>
                      Ungraded
                    </Typography>
                    <Typography variant="h5" sx={{ fontWeight: 500, lineHeight: 1.1 }}>
                      {stats.ungraded}
                    </Typography>
                  </Box>
                </Stack>
              </CardContent>
            </Card>
          </Grid>
          <Grid size={{ xs: 12, sm: 6, md: 2.4 }}>
            <Card
              variant="outlined"
              sx={{
                borderColor: stats.upcoming > 0 ? alpha(theme.palette.primary.main, 0.5) : undefined,
                bgcolor: stats.upcoming > 0 ? alpha(theme.palette.primary.main, 0.06) : undefined,
              }}
            >
              <CardContent sx={{ p: 1.5, '&:last-child': { pb: 1.5 } }}>
                <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
                  <EventIcon sx={{ color: 'primary.main', fontSize: 22 }} />
                  <Box>
                    <Typography variant="caption" color="text.secondary" sx={{ fontWeight: 600 }}>
                      Upcoming
                    </Typography>
                    <Typography variant="h5" sx={{ fontWeight: 500, lineHeight: 1.1, color: stats.upcoming > 0 ? 'primary.main' : 'text.primary' }}>
                      {stats.upcoming}
                    </Typography>
                  </Box>
                </Stack>
              </CardContent>
            </Card>
          </Grid>
      </Grid>

      {/* ===== Category breakdown =====
          Each category card shows count + average. Click to filter the table
          below to that category — clicking the active card un-filters. The
          selected card gets a colored ring so the active filter is visible. */}
      {categoryStats.length > 0 && (
        <Box sx={{ mb: 3 }}>
          <Stack direction="row" spacing={1} sx={{ alignItems: 'center', mb: 1 }}>
            <Typography variant="overline" color="text.secondary" sx={{ fontWeight: 600, letterSpacing: 1 }}>
              Category Breakdown
            </Typography>
            {categoryFilter && (
              <Chip
                label={`Filtered: ${categoryFilter}`}
                size="small"
                color="primary"
                onDelete={() => setCategoryFilter(null)}
              />
            )}
          </Stack>
          <Grid container spacing={2}>
            {categoryStats.map((cat) => {
              const catColor = gradeColor(cat.avg ?? undefined, theme);
              const active = categoryFilter === cat.name;
              return (
                <Grid key={cat.name} size={{ xs: 12, sm: 6, md: 4 }}>
                  <Card
                    variant="outlined"
                    sx={{
                      height: '100%',
                      borderColor: active ? catColor : undefined,
                      borderWidth: active ? 2 : 1,
                      bgcolor: active ? alpha(catColor, 0.06) : undefined,
                    }}
                  >
                    <CardActionArea
                      onClick={() => setCategoryFilter(active ? null : cat.name)}
                      aria-label={active ? `Clear ${cat.name} filter` : `Filter by ${cat.name}`}
                    >
                      <CardContent>
                        <Stack direction="row" spacing={1} sx={{ alignItems: 'center', justifyContent: 'space-between' }}>
                          <Typography variant="body2" color="text.secondary" sx={{ fontWeight: 500, textTransform: 'uppercase', letterSpacing: 0.5, fontSize: '0.7rem' }}>
                            {cat.name}
                          </Typography>
                          {active && <Chip size="small" label="Active" color="primary" sx={{ height: 18, fontSize: '0.6rem' }} />}
                        </Stack>
                        <Stack direction="row" spacing={1} sx={{ alignItems: 'baseline', mt: 0.5 }}>
                          {cat.avg != null ? (
                            <Typography variant="h4" sx={{ fontSize: '1.75rem', fontWeight: 500, color: catColor }}>
                              {cat.avg.toFixed(1)}%
                            </Typography>
                          ) : (
                            <Typography variant="h4" sx={{ fontSize: '1.75rem', fontWeight: 500, color: 'text.disabled' }}>
                              —
                            </Typography>
                          )}
                          <Typography variant="caption" color="text.secondary">
                            {cat.graded}/{cat.count} graded
                          </Typography>
                        </Stack>
                        {cat.avg != null && (
                          <LinearProgress
                            variant="determinate"
                            value={Math.min(100, cat.avg)}
                            sx={{
                              mt: 1,
                              height: 4,
                              borderRadius: 2,
                              bgcolor: alpha(catColor, 0.15),
                              '& .MuiLinearProgress-bar': { bgcolor: catColor },
                            }}
                          />
                        )}
                      </CardContent>
                    </CardActionArea>
                  </Card>
                </Grid>
              );
            })}
          </Grid>
        </Box>
      )}

      {/* ===== Category-weight transparency =====
          Only shown when we can identify which assignment moved the needle most.
          Suppress for tiny deltas that are just floating-point noise. */}
      {impactfulChange && Math.abs(impactfulChange.delta) >= 0.1 && (
        <Box sx={{ mb: 3 }}>
          <Typography variant="overline" color="text.secondary" sx={{ fontWeight: 600, letterSpacing: 1 }}>
            Grade Change Driver
          </Typography>
          <Card variant="outlined" sx={{ mt: 1 }}>
            <CardContent sx={{ py: 1.5, '&:last-child': { pb: 1.5 } }}>
              <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
                {impactfulChange.delta > 0 ? (
                  <TrendingUpIcon sx={{ color: 'success.main', fontSize: 20 }} />
                ) : (
                  <TrendingDownIcon sx={{ color: 'error.main', fontSize: 20 }} />
                )}
                <Box>
                  <Typography variant="body2">
                    <strong>{impactfulChange.assignment.title}</strong>
                    {impactfulChange.assignment.category && (
                      <Box component="span" sx={{ color: 'text.secondary' }}> · {impactfulChange.assignment.category}</Box>
                    )}
                  </Typography>
                  <Typography variant="caption" color="text.secondary">
                    Moved overall grade by{' '}
                    <Box component="span" sx={{ fontWeight: 600, color: impactfulChange.delta > 0 ? 'success.main' : 'error.main' }}>
                      {impactfulChange.delta > 0 ? '+' : ''}{impactfulChange.delta.toFixed(2)}%
                    </Box>
                    {' '}since last sync
                  </Typography>
                </Box>
              </Stack>
            </CardContent>
          </Card>
        </Box>
      )}

      {/* ===== Quick-filter chips =====
          One-click lenses on the table. Counts are baked into the labels so
          the user knows whether clicking will turn up anything. */}
      {shownHomework.length > 0 && (
        <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap', mb: 2 }}>
          <Chip
            label={`All · ${stats.total}`}
            color={filterMode === 'all' ? 'primary' : 'default'}
            variant={filterMode === 'all' ? 'filled' : 'outlined'}
            onClick={() => setFilterMode('all')}
            clickable
          />
          <Chip
            icon={<ErrorOutlineIcon />}
            label={`Missing · ${stats.missing}`}
            color={filterMode === 'missing' ? 'error' : 'default'}
            variant={filterMode === 'missing' ? 'filled' : 'outlined'}
            onClick={() => setFilterMode(filterMode === 'missing' ? 'all' : 'missing')}
            disabled={stats.missing === 0}
            clickable
          />
          <Chip
            icon={<WarningAmberIcon />}
            label={`Late · ${stats.late}`}
            color={filterMode === 'late' ? 'warning' : 'default'}
            variant={filterMode === 'late' ? 'filled' : 'outlined'}
            onClick={() => setFilterMode(filterMode === 'late' ? 'all' : 'late')}
            disabled={stats.late === 0}
            clickable
          />
          <Chip
            icon={<HelpOutlineIcon />}
            label={`Ungraded · ${stats.ungraded}`}
            color={filterMode === 'ungraded' ? 'default' : 'default'}
            variant={filterMode === 'ungraded' ? 'filled' : 'outlined'}
            onClick={() => setFilterMode(filterMode === 'ungraded' ? 'all' : 'ungraded')}
            disabled={stats.ungraded === 0}
            clickable
          />
          <Chip
            icon={<EventIcon />}
            label={`Upcoming · ${stats.upcoming}`}
            color={filterMode === 'upcoming' ? 'primary' : 'default'}
            variant={filterMode === 'upcoming' ? 'filled' : 'outlined'}
            onClick={() => setFilterMode(filterMode === 'upcoming' ? 'all' : 'upcoming')}
            disabled={stats.upcoming === 0}
            clickable
          />
          <Chip
            icon={<CheckCircleOutlineIcon />}
            label={`Graded · ${stats.graded}`}
            color={filterMode === 'graded' ? 'success' : 'default'}
            variant={filterMode === 'graded' ? 'filled' : 'outlined'}
            onClick={() => setFilterMode(filterMode === 'graded' ? 'all' : 'graded')}
            disabled={stats.graded === 0}
            clickable
          />
        </Stack>
      )}

      {/* ===== Search + sort row ===== */}
      <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 2, alignItems: 'center', mb: 2 }}>
        <Typography variant="overline" color="text.secondary" sx={{ fontWeight: 600, letterSpacing: 1, flex: 1 }}>
          {filteredSorted.length === shownHomework.length
            ? `All Assignments · ${shownHomework.length}`
            : `Showing ${filteredSorted.length} of ${shownHomework.length}`}
        </Typography>
        {hasActiveFilter && (
          <Button
            size="small"
            variant="text"
            onClick={() => {
              setFilterMode('all');
              setCategoryFilter(null);
              setQuery('');
            }}
          >
            Clear filters
          </Button>
        )}
        <TextField
          placeholder="Search assignments…"
          size="small"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          slotProps={{
            input: {
              startAdornment: (
                <InputAdornment position="start">
                  <SearchIcon fontSize="small" />
                </InputAdornment>
              ),
            },
          }}
          sx={{ minWidth: 240 }}
        />
        <ToggleButtonGroup
          size="small"
          value={sortMode}
          exclusive
          onChange={(_, v) => v && setSortMode(v)}
        >
          <ToggleButton value="due-desc">Recent</ToggleButton>
          <ToggleButton value="due-asc">Oldest</ToggleButton>
          <ToggleButton value="category">Category</ToggleButton>
        </ToggleButtonGroup>
      </Box>

      {/* ===== Assignments table =====
          When sorted by due-desc the rows are bucketed into time groups
          ("Upcoming", "This Week", "Last Week", …) with subtle section
          headers. Flagged rows get a faint left-border stripe + bg tint
          matching their flag severity (red=missing, orange=late). */}
      {classHomework.length === 0 ? (
        <Alert severity="info" variant="outlined">
          No assignments yet for this class. Click <strong>Sync</strong> to pull the latest from PowerSchool.
        </Alert>
      ) : filteredSorted.length === 0 ? (
        <Alert severity="info" variant="outlined">
          No assignments match the current filters.{' '}
          <Box
            component="span"
            onClick={() => {
              setFilterMode('all');
              setCategoryFilter(null);
              setQuery('');
            }}
            sx={{ color: 'primary.main', cursor: 'pointer', textDecoration: 'underline', fontWeight: 500 }}
          >
            Clear filters
          </Box>
        </Alert>
      ) : (
        <>
        <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 0.75 }}>
          {sandboxOn
            ? 'Type a pretend score (%) next to any assignment. Clear the box to go back to the real score.'
            : 'Tip: click any assignment to see how a different score would change your grade.'}
        </Typography>
        <Card variant="outlined" sx={{ overflow: 'hidden' }}>
          {groupedRows.map((group) => (
            <BucketGroup
              key={group.bucket}
              group={group}
              theme={theme}
              onSelectAssignment={setSimAssignment}
              sandbox={sandboxOn ? { overrides: sandbox.overrides, realById: realById, onChange: sandbox.setScore } : undefined}
            />
          ))}
        </Card>
        </>
      )}

      {cls && (
        <WhatIfDialog
          open={whatIfOpen}
          onClose={() => setWhatIfOpen(false)}
          cls={cls}
          homework={shownHomework}
        />
      )}

      {cls && (
        <AssignmentGradeSimulatorDialog
          open={!!simAssignment}
          onClose={() => setSimAssignment(null)}
          // In the Grade Sandbox the prediction builds on the pretend scores, and "grade now" is the pretend grade.
          cls={sandboxOn && pretendGrade != null ? { ...cls, gradePercent: pretendGrade } : cls}
          homework={shownHomework}
          assignment={simAssignment ? (shownHomework.find((h) => h.id === simAssignment.id) ?? simAssignment) : null}
          onApply={sandboxOn && simAssignment ? (value) => sandbox.setScore(overrideKey(simAssignment), value) : undefined}
        />
      )}

      <FinalGradeDialog
        open={finalCalcOpen}
        onClose={() => setFinalCalcOpen(false)}
        currentGrade={displayPercent ?? null}
        className={sandboxOn ? `${cls?.name} (Grade Sandbox)` : cls?.name}
        homework={shownHomework}
      />

      {/* Turning the sandbox on when pretend grades were saved before. The
          default (focused) answer is the real grades. */}
      <Dialog open={sandbox.asking} onClose={sandbox.cancelAsk} maxWidth="xs" fullWidth>
        <DialogTitle>Load your previous pretend grades?</DialogTitle>
        <DialogContent>
          <Typography variant="body2" color="text.secondary">
            You saved pretend grades for {cls?.name} last time. Pick up where you left off, or start from your real grades?
            Starting from real grades replaces the saved pretend grades.
          </Typography>
        </DialogContent>
        <DialogActions sx={{ flexWrap: 'wrap', gap: 1 }}>
          <Button onClick={sandbox.cancelAsk}>Cancel</Button>
          <Button onClick={() => sandbox.start(true)}>Load previous</Button>
          <Button variant="contained" autoFocus onClick={() => sandbox.start(false)}>Use real grades</Button>
        </DialogActions>
      </Dialog>

      <Dialog open={resetConfirmOpen} onClose={() => setResetConfirmOpen(false)} maxWidth="xs" fullWidth>
        <DialogTitle>Reset all pretend grades?</DialogTitle>
        <DialogContent>
          <Typography variant="body2" color="text.secondary">
            This puts every assignment back to its real score and deletes the saved pretend grades for {cls?.name}.
          </Typography>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setResetConfirmOpen(false)}>Cancel</Button>
          <Button
            color="warning"
            variant="contained"
            onClick={async () => {
              setResetConfirmOpen(false);
              await sandbox.reset();
              setSnackbar({ open: true, message: 'Pretend grades reset to your real grades.', severity: 'success' });
            }}
          >
            Reset
          </Button>
        </DialogActions>
      </Dialog>

      <Snackbar
        open={snackbar.open}
        autoHideDuration={5000}
        onClose={() => setSnackbar({ ...snackbar, open: false })}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
      >
        <Alert severity={snackbar.severity} onClose={() => setSnackbar({ ...snackbar, open: false })} variant="filled">
          {snackbar.message}
        </Alert>
      </Snackbar>
    </Box>
  );
}

function BucketGroup({
  group,
  theme,
  onSelectAssignment,
  sandbox,
}: {
  group: { bucket: TimeBucket | 'all'; items: Homework[] };
  theme: Theme;
  onSelectAssignment?: (h: Homework) => void;
  sandbox?: { overrides: Record<string, number>; realById: Map<string, Homework>; onChange: (key: string, percent: number | null) => void };
}) {
  const showHeader = group.bucket !== 'all';
  return (
    <>
      {showHeader && (
        <Box
          sx={{
            px: 2,
            pt: 2,
            pb: 0.75,
            display: 'flex',
            alignItems: 'center',
            gap: 1.5,
          }}
        >
          <Typography
            sx={{
              fontSize: '0.63rem',
              fontWeight: 700,
              textTransform: 'uppercase',
              letterSpacing: 1.2,
              color: 'text.disabled',
              whiteSpace: 'nowrap',
            }}
          >
            {group.bucket}
          </Typography>
          <Box sx={{ flex: 1, height: '1px', bgcolor: 'divider' }} />
          <Typography sx={{ fontSize: '0.63rem', color: 'text.disabled' }}>
            {group.items.length}
          </Typography>
        </Box>
      )}
      {group.items.map((h) => {
        const pct = homeworkPercent(h);
        const rowColor = pct != null ? gradeColor(pct, theme) : theme.palette.text.disabled;
        const missing = isMissing(h);
        const late = isLate(h);
        const stripeColor = missing
          ? theme.palette.error.main
          : late
            ? theme.palette.warning.main
            : null;
        return (
          <Box
            key={h.id}
            role={onSelectAssignment ? 'button' : undefined}
            tabIndex={onSelectAssignment ? 0 : undefined}
            onClick={onSelectAssignment ? () => onSelectAssignment(h) : undefined}
            onKeyDown={onSelectAssignment ? (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelectAssignment(h); } } : undefined}
            sx={{
              display: 'flex',
              alignItems: 'center',
              gap: 2,
              px: 2,
              py: 1.25,
              cursor: onSelectAssignment ? 'pointer' : 'default',
              borderBottom: '1px solid',
              borderColor: 'divider',
              bgcolor: stripeColor ? alpha(stripeColor, 0.04) : 'transparent',
              borderLeft: stripeColor ? `3px solid ${stripeColor}` : '3px solid transparent',
              '&:last-child': { borderBottom: 0 },
              '@media (hover: hover) and (pointer: fine)': {
                '&:hover': { bgcolor: stripeColor ? alpha(stripeColor, 0.08) : 'action.hover' },
              },
              '&:focus-visible': { outline: '2px solid', outlineColor: 'primary.main', outlineOffset: -2 },
            }}
          >
            <Box sx={{ flex: 1, minWidth: 0 }}>
              <Typography variant="body2" sx={{ fontWeight: 500, lineHeight: 1.3 }} noWrap>
                {h.title}
              </Typography>
              <Stack direction="row" spacing={0.75} sx={{ alignItems: 'center', mt: 0.375, flexWrap: 'wrap' }}>
                {h.category && (
                  <Box
                    sx={{
                      px: 0.75,
                      py: 0.25,
                      borderRadius: 10,
                      bgcolor: alpha(theme.palette.text.secondary, 0.1),
                      fontSize: '0.65rem',
                      color: 'text.secondary',
                      lineHeight: 1.4,
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {h.category}
                  </Box>
                )}
                <Typography variant="caption" color="text.disabled" sx={{ fontSize: '0.68rem' }}>
                  {relativeDueLabel(h.dueDate)}
                </Typography>
                {h.flags && (
                  <Chip
                    label={h.flags}
                    size="small"
                    color={flagSeverity(h.flags)}
                    sx={{ height: 16, fontSize: '0.6rem', fontWeight: 700 }}
                  />
                )}
              </Stack>
              {h.teacherNote && (
                <Box sx={{ display: 'flex', alignItems: 'flex-start', gap: 0.5, mt: 0.5 }}>
                  <ChatBubbleOutlineIcon sx={{ fontSize: 13, color: 'info.main', mt: '2px', flexShrink: 0 }} />
                  <Typography
                    variant="caption"
                    sx={{
                      fontStyle: 'italic',
                      color: 'info.main',
                      lineHeight: 1.35,
                      wordBreak: 'break-word',
                    }}
                  >
                    {h.teacherNote}
                  </Typography>
                </Box>
              )}
            </Box>
            {sandbox && (
              <SandboxScoreField h={h} real={sandbox.realById.get(h.id) ?? h} override={sandbox.overrides[overrideKey(h)]} onChange={sandbox.onChange} />
            )}
            <Box sx={{ flexShrink: 0, textAlign: 'right' }}>
              {h.score && !sandbox && (
                <Typography
                  variant="body2"
                  sx={{ fontWeight: 600, color: pct != null ? rowColor : 'text.primary', lineHeight: 1.2 }}
                >
                  {h.score}
                </Typography>
              )}
              {pct != null ? (
                <Box
                  sx={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    px: 0.875,
                    py: 0.25,
                    borderRadius: 10,
                    bgcolor: alpha(rowColor, 0.12),
                    color: rowColor,
                    fontSize: '0.7rem',
                    fontWeight: 700,
                    mt: h.score ? 0.375 : 0,
                  }}
                >
                  {pct.toFixed(1)}%
                </Box>
              ) : !h.score && !h.flags ? (
                <Typography variant="body2" color="text.disabled">—</Typography>
              ) : null}
            </Box>
          </Box>
        );
      })}
    </>
  );
}

// One row's pretend-score input in the Grade Sandbox. Shows the real score as
// the placeholder; clearing the box goes back to the real score.
function SandboxScoreField({
  h, real, override, onChange,
}: {
  h: Homework;
  real: Homework;
  override: number | undefined;
  onChange: (key: string, percent: number | null) => void;
}) {
  const isEc = isExtraCreditItem(real);
  const realEc = extraCreditPoints(real.score);
  const realPct = isEc ? realEc : homeworkPercent(real);
  const possible = isEc ? undefined : pointsPossible(real);
  const key = overrideKey(h);
  // While the field is being edited keep exactly what was typed ("85."); otherwise follow the saved value (so a reset elsewhere clears it).
  const [draft, setDraft] = useState<string | null>(null);
  const text = draft ?? (override !== undefined ? String(override) : '');
  const shownPct = override ?? realPct;
  return (
    <Box sx={{ flexShrink: 0, textAlign: 'right' }} onClick={(e) => e.stopPropagation()}>
      <TextField
        size="small"
        value={text}
        onBlur={() => setDraft(null)}
        onChange={(e) => {
          const v = e.target.value;
          setDraft(v);
          if (v.trim() === '') { onChange(key, null); return; }
          const n = Number(v);
          if (Number.isFinite(n) && n >= 0 && n <= 200) onChange(key, n);
        }}
        placeholder={realPct != null ? (isEc ? String(realPct) : realPct.toFixed(0)) : '—'}
        error={text.trim() !== '' && !(Number(text) >= 0 && Number(text) <= 200)}
        slotProps={{
          htmlInput: { inputMode: 'decimal', 'aria-label': `Pretend ${isEc ? 'extra credit points' : 'score percent'} for ${h.title}`, style: { textAlign: 'right', width: 52 } },
          input: { endAdornment: <InputAdornment position="end">{isEc ? 'pts' : '%'}</InputAdornment> },
        }}
        sx={{ '& .MuiOutlinedInput-root': { bgcolor: override !== undefined ? 'action.selected' : undefined } }}
      />
      <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.25, minHeight: '1.2em' }}>
        {override !== undefined
          ? `${possible && shownPct != null ? `≈ ${((shownPct / 100) * possible).toFixed(1).replace(/\.0$/, '')}/${possible} · ` : ''}real: ${h.score || (realPct != null ? `${realPct.toFixed(1)}%` : 'ungraded')}${isEc ? ' (extra credit)' : ''}`
          : h.score || ''}
      </Typography>
    </Box>
  );
}
