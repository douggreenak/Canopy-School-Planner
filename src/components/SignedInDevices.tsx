'use client';
import { useCallback, useEffect, useState } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Chip from '@mui/material/Chip';
import Divider from '@mui/material/Divider';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import dayjs from 'dayjs';
import type { SessionInfo } from '@/lib/db';

const when = (ms: number | null) => (ms ? dayjs(ms).format('MMM D, h:mm A') : 'unknown');

/** Where the account is signed in, with sign-out per device. Loads once `open`. */
export default function SignedInDevices({ open }: { open: boolean }) {
  const [sessions, setSessions] = useState<SessionInfo[] | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const res = await fetch('/api/sessions').catch(() => null);
    if (!res?.ok) return setError('Could not load your signed-in devices.');
    setSessions(await res.json());
    setError('');
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- state is set after the request resolves
    if (open) load();
  }, [open, load]);

  const signOut = async (query: string) => {
    setBusy(true);
    const res = await fetch(`/api/sessions?${query}`, { method: 'DELETE' }).catch(() => null);
    await load();
    // 404 means it was already signed out; the reload above shows that.
    if (!res || (!res.ok && res.status !== 404)) setError('Could not sign that device out. Please try again.');
    setBusy(false);
  };

  return (
    <Box sx={{ mt: 3, maxWidth: 520 }}>
      <Divider sx={{ mb: 2 }} />
      <Typography variant="body2" sx={{ fontWeight: 600, mb: 1 }}>Signed-in devices</Typography>
      {error && <Alert severity="error" sx={{ mb: 1 }}>{error}</Alert>}
      <Stack spacing={1}>
        {sessions?.map((s) => (
          <Stack key={s.id} direction="row" spacing={1} sx={{ alignItems: 'center' }}>
            <Box sx={{ flex: 1, minWidth: 0 }}>
              <Typography variant="body2">{s.device || 'Unknown device'}</Typography>
              <Typography variant="caption" color="text.secondary">
                Signed in {when(s.createdAt)} · last active {when(s.lastSeenAt)}
              </Typography>
            </Box>
            {s.current
              ? <Chip size="small" color="primary" label="This device" />
              : <Button size="small" disabled={busy} onClick={() => signOut(`id=${s.id}`)}>Sign out</Button>}
          </Stack>
        ))}
      </Stack>
      {sessions && sessions.some((s) => !s.current) && (
        <Button variant="outlined" color="error" size="small" disabled={busy} onClick={() => signOut('others=1')} sx={{ mt: 1.5 }}>
          Sign out everywhere else
        </Button>
      )}
      <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 1 }}>
        This doesn&apos;t affect API tokens or your calendar link.
      </Typography>
    </Box>
  );
}
