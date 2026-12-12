'use client';
// Settings → Backup & Restore. Export a full, UNENCRYPTED JSON copy of the
// account (no passwords in it), or import one — which erases the account's
// data and replaces it. Both directions ask for the account password.
import { useRef, useState } from 'react';
import Accordion from '@mui/material/Accordion';
import AccordionSummary from '@mui/material/AccordionSummary';
import AccordionDetails from '@mui/material/AccordionDetails';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import BackupIcon from '@mui/icons-material/Backup';
import DownloadIcon from '@mui/icons-material/Download';
import UploadFileIcon from '@mui/icons-material/UploadFile';
import Alert from '@mui/material/Alert';
import Button from '@mui/material/Button';
import Checkbox from '@mui/material/Checkbox';
import CircularProgress from '@mui/material/CircularProgress';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import FormControlLabel from '@mui/material/FormControlLabel';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { clearClientCache } from '@/lib/hooks';

interface Parsed {
  raw: unknown;
  fileName: string;
  counts: { classes: number; homework: number; exams: number; tasks: number };
  hasPowerSchool: boolean;
  otherSchools: { id: string; schoolName: string }[];
  exportedAt: string;
}

const len = (v: unknown) => (Array.isArray(v) ? v.length : 0);

function describe(raw: unknown, fileName: string): Parsed | string {
  if (!raw || typeof raw !== 'object') return 'That file is not a Canopy backup.';
  const o = raw as Record<string, unknown>;
  if (o.format !== 'canopy-backup') return 'That file is not a Canopy backup.';
  const ps = o.powerschool as { url?: string; username?: string } | null | undefined;
  const schools = Array.isArray(o.otherSchools) ? (o.otherSchools as { id?: unknown; schoolName?: unknown }[]) : [];
  return {
    raw, fileName,
    counts: { classes: len(o.classes), homework: len(o.homework), exams: len(o.exams), tasks: len(o.tasks) },
    hasPowerSchool: !!(ps && (ps.url || ps.username)),
    otherSchools: schools.filter((s) => typeof s.id === 'string').map((s) => ({ id: s.id as string, schoolName: String(s.schoolName ?? 'Other school') })),
    exportedAt: typeof o.exportedAt === 'string' ? o.exportedAt : '',
  };
}

async function errorOf(res: Response): Promise<{ message: string; code?: string }> {
  if (res.status === 413) return { message: 'That backup is too large to import through the website (the limit is about 4 MB).' };
  try {
    const j = await res.json();
    return { message: j.error || 'Something went wrong.', code: j.code };
  } catch {
    return { message: 'Something went wrong.' };
  }
}

export default function BackupSection() {
  const [exportOpen, setExportOpen] = useState(false);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState<{ severity: 'success' | 'info'; text: string } | null>(null);

  const fileInput = useRef<HTMLInputElement>(null);
  const [parsed, setParsed] = useState<Parsed | null>(null);
  const [psPassword, setPsPassword] = useState('');
  const [skipPs, setSkipPs] = useState(false);
  const [schoolPw, setSchoolPw] = useState<Record<string, string>>({});
  const [fileError, setFileError] = useState('');

  const closeExport = () => { setExportOpen(false); setPassword(''); setError(''); };
  const closeImport = () => { setParsed(null); setPassword(''); setPsPassword(''); setSkipPs(false); setSchoolPw({}); setError(''); };

  const doExport = async () => {
    setBusy(true); setError('');
    try {
      const res = await fetch('/api/backup', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'export', password }) });
      if (!res.ok) { setError((await errorOf(res)).message); return; }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `canopy-backup-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      closeExport();
      setNotice({ severity: 'success', text: 'Backup downloaded. It is not encrypted and contains no passwords — keep it somewhere private.' });
    } catch {
      setError('Could not reach the server.');
    } finally {
      setBusy(false);
    }
  };

  const onFile = async (file: File | undefined) => {
    setFileError(''); setNotice(null);
    if (!file) return;
    try {
      const result = describe(JSON.parse(await file.text()), file.name);
      if (typeof result === 'string') { setFileError(result); return; }
      setParsed(result);
    } catch {
      setFileError('That file is not valid JSON.');
    }
  };

  const psNeeded = !!parsed?.hasPowerSchool;
  const canImport = !!parsed && !!password && !busy && (!psNeeded || skipPs || !!psPassword);

  const doImport = async () => {
    if (!parsed) return;
    setBusy(true); setError('');
    try {
      const res = await fetch('/api/backup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'import', password, backup: parsed.raw,
          powerschoolPassword: psNeeded && !skipPs ? psPassword : undefined,
          skipPowerschool: psNeeded && skipPs ? true : undefined,
          schoolPasswords: schoolPw,
        }),
      });
      if (!res.ok) { setError((await errorOf(res)).message); return; }
      const out = await res.json();
      clearClientCache();
      closeImport();
      setNotice({ severity: 'success', text: `Backup restored: ${out.counts.classes} classes, ${out.counts.homework} assignments, ${out.counts.exams} exams, ${out.counts.tasks} tasks. Reloading…` });
      setTimeout(() => window.location.reload(), 1500);
    } catch {
      setError('Could not reach the server.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Accordion id="settings-backup" disableGutters sx={{ '&:before': { display: 'none' } }}>
      <AccordionSummary expandIcon={<ExpandMoreIcon />}>
        <Typography variant="h6" sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
          <BackupIcon color="primary" /> Backup &amp; Restore
        </Typography>
      </AccordionSummary>
      <AccordionDetails>
        <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
          Download everything in your account — classes, assignments and grades, exams, tasks, schedule changes, grade history, the sync log, pretend grades and settings — as one JSON file.
          The file is <strong>not encrypted</strong>, so keep it private. Your passwords (Canopy, PowerSchool and other schools) are never included.
        </Typography>
        {notice && <Alert severity={notice.severity} sx={{ mb: 2 }} onClose={() => setNotice(null)}>{notice.text}</Alert>}
        {fileError && <Alert severity="error" sx={{ mb: 2 }} onClose={() => setFileError('')}>{fileError}</Alert>}
        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5}>
          <Button variant="outlined" startIcon={<DownloadIcon />} onClick={() => setExportOpen(true)}>Export backup</Button>
          <Button variant="outlined" color="warning" startIcon={<UploadFileIcon />} onClick={() => fileInput.current?.click()}>Import backup…</Button>
          <input ref={fileInput} type="file" accept="application/json,.json" hidden onChange={(e) => { void onFile(e.target.files?.[0]); e.target.value = ''; }} />
        </Stack>

        {/* Export: confirm password */}
        <Dialog open={exportOpen} onClose={busy ? undefined : closeExport} maxWidth="xs" fullWidth>
          <DialogTitle>Export your data</DialogTitle>
          <DialogContent>
            <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
              Enter your password to download an unencrypted copy of your account data.
            </Typography>
            {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}
            <TextField
              autoFocus fullWidth size="small" type="password" label="Your password" autoComplete="current-password"
              value={password} onChange={(e) => setPassword(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && password && !busy) void doExport(); }}
            />
          </DialogContent>
          <DialogActions>
            <Button onClick={closeExport} disabled={busy}>Cancel</Button>
            <Button variant="contained" onClick={doExport} disabled={!password || busy} startIcon={busy ? <CircularProgress size={16} color="inherit" /> : <DownloadIcon />}>Download</Button>
          </DialogActions>
        </Dialog>

        {/* Import: confirm + passwords */}
        <Dialog open={!!parsed} onClose={busy ? undefined : closeImport} maxWidth="xs" fullWidth>
          <DialogTitle>Replace your data with this backup?</DialogTitle>
          <DialogContent>
            {parsed && (
              <Stack spacing={2}>
                <Alert severity="warning">
                  This <strong>erases everything currently in your account</strong> (classes, assignments, exams, tasks, grade history, settings…) and replaces it with the backup. It cannot be undone. Your login, sign-ins and API tokens are kept.
                </Alert>
                <Typography variant="body2" color="text.secondary">
                  {parsed.fileName}{parsed.exportedAt ? ` · saved ${new Date(parsed.exportedAt).toLocaleString()}` : ''}<br />
                  {parsed.counts.classes} classes · {parsed.counts.homework} assignments · {parsed.counts.exams} exams · {parsed.counts.tasks} tasks
                </Typography>
                {error && <Alert severity="error">{error}</Alert>}
                {psNeeded && (
                  <>
                    <Typography variant="body2">
                      PowerSchool sync was set up in this backup. Passwords aren&apos;t saved in backups, so enter your PowerSchool password to turn it back on.
                    </Typography>
                    <TextField
                      fullWidth size="small" type="password" label="PowerSchool password" autoComplete="off"
                      value={psPassword} onChange={(e) => setPsPassword(e.target.value)} disabled={skipPs}
                    />
                    <FormControlLabel
                      control={<Checkbox size="small" checked={skipPs} onChange={(e) => setSkipPs(e.target.checked)} />}
                      label="Skip for now (PowerSchool sync stays off until you re-enter it in Settings)"
                    />
                  </>
                )}
                {parsed.otherSchools.map((s) => (
                  <TextField
                    key={s.id} fullWidth size="small" type="password" autoComplete="off"
                    label={`Password for ${s.schoolName} (optional)`}
                    value={schoolPw[s.id] ?? ''} onChange={(e) => setSchoolPw((p) => ({ ...p, [s.id]: e.target.value }))}
                  />
                ))}
                <TextField
                  fullWidth size="small" type="password" label="Your Canopy password" autoComplete="current-password"
                  value={password} onChange={(e) => setPassword(e.target.value)}
                  helperText="Required to confirm"
                />
              </Stack>
            )}
          </DialogContent>
          <DialogActions>
            <Button onClick={closeImport} disabled={busy}>Cancel</Button>
            <Button variant="contained" color="warning" onClick={doImport} disabled={!canImport} startIcon={busy ? <CircularProgress size={16} color="inherit" /> : <UploadFileIcon />}>
              Erase &amp; restore
            </Button>
          </DialogActions>
        </Dialog>
      </AccordionDetails>
    </Accordion>
  );
}
