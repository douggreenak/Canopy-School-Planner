'use client';
import { useState } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import TextField from '@mui/material/TextField';

interface Props {
  classId: string;
  target?: number;
  /** The real grade — pretend (sandbox) grades don't count toward the goal. */
  grade?: number;
  onSaved: () => void;
}

/** The target-grade button for a class, with a warning while the grade is below it. */
export default function TargetGrade({ classId, target, grade, onSaved }: Props) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const value = Number(draft);
  const valid = draft.trim() !== '' && value >= 1 && value <= 100;
  const below = target != null && grade != null && grade < target;

  const save = async (next: number | null) => {
    setSaving(true);
    setError('');
    const res = await fetch('/api/classes', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: classId, targetPercent: next }),
    }).catch(() => null);
    setSaving(false);
    if (!res?.ok) return setError('Could not save the target. Please try again.');
    setOpen(false);
    onSaved();
  };

  return (
    <Box sx={{ mt: 1 }}>
      {below && (
        <Alert severity="warning" sx={{ mb: 1 }}>
          Your grade is {(target - grade).toFixed(1)}% below your {target}% target.
        </Alert>
      )}
      <Button size="small" onClick={() => { setDraft(target != null ? String(target) : ''); setError(''); setOpen(true); }}>
        {target != null ? `Target: ${target}% · Change` : 'Set a target grade'}
      </Button>
      <Dialog open={open} onClose={() => setOpen(false)} maxWidth="xs" fullWidth>
        <form onSubmit={(e) => { e.preventDefault(); if (valid && !saving) save(value); }}>
          <DialogTitle>Target grade</DialogTitle>
          <DialogContent>
            <TextField
              autoFocus
              fullWidth
              margin="dense"
              type="number"
              label="Target (%)"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              slotProps={{ htmlInput: { min: 1, max: 100, step: 'any' } }}
              helperText="You'll see a warning when your grade is below this."
            />
            {error && <Alert severity="error" sx={{ mt: 1 }}>{error}</Alert>}
          </DialogContent>
          <DialogActions>
            {target != null && <Button color="error" disabled={saving} onClick={() => save(null)}>Remove</Button>}
            <Button onClick={() => setOpen(false)}>Cancel</Button>
            <Button type="submit" variant="contained" disabled={!valid || saving}>Save</Button>
          </DialogActions>
        </form>
      </Dialog>
    </Box>
  );
}
