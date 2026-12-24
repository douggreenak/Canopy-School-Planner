'use client';
import { useEffect, useState } from 'react';
import Alert from '@mui/material/Alert';
import Button from '@mui/material/Button';
import FormControlLabel from '@mui/material/FormControlLabel';
import Stack from '@mui/material/Stack';
import Switch from '@mui/material/Switch';
import Typography from '@mui/material/Typography';
import { apiGet, apiPost, useSettings } from '@/lib/hooks';
import { pushSupported, pushEnabled, enablePush, disablePush } from '@/lib/pushClient';

const KINDS = [
  ['notifyGrades', 'New or changed grades'],
  ['notifyMissing', 'Assignments marked missing'],
  ['notifyDue', 'A reminder of what is due tomorrow'],
] as const;

export default function NotificationsBody() {
  const { data: settings, refetch } = useSettings();
  const [userId, setUserId] = useState('');
  const [on, setOn] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; severity: 'info' | 'error' } | null>(null);
  const supported = pushSupported();

  useEffect(() => {
    apiGet<{ user: { id: string } | null }>('/api/auth').then(async ({ user }) => {
      if (!user) return;
      setUserId(user.id);
      setOn(await pushEnabled(user.id));
    }).catch(() => setOn(false));
  }, []);

  const run = async (action: () => Promise<string | void>) => {
    setBusy(true);
    setMessage(null);
    try {
      const text = await action();
      if (text) setMessage({ text, severity: 'info' });
    } catch (e) {
      setMessage({ text: (e as Error).message, severity: 'error' });
    }
    setBusy(false);
  };

  const toggle = () => run(async () => {
    if (on) await disablePush();
    else await enablePush(userId);
    setOn(!on);
  });

  const test = () => run(async () => {
    const { sent } = await apiPost<object>('/api/notifications', { test: true }) as unknown as { sent: number };
    return sent > 0 ? 'Sent. It should appear in a moment.' : 'Could not send to this device. Turn notifications off and on again.';
  });

  if (!supported) {
    return (
      <Alert severity="info">
        This browser can&apos;t receive notifications here. On an iPhone or iPad, first add Canopy to your Home Screen
        (Share → Add to Home Screen) and open it from there.
      </Alert>
    );
  }

  return (
    <Stack spacing={1.5} sx={{ alignItems: 'flex-start' }}>
      <Typography variant="body2" color="text.secondary">
        Notifications are set up per device and never show your scores. Grade and missing-work alerts arrive after a
        sync; scheduled syncs run early in the morning.
      </Typography>
      <Stack direction="row" spacing={1}>
        <Button variant={on ? 'outlined' : 'contained'} disabled={busy || on === null || !userId} onClick={toggle}>
          {on ? 'Turn off on this device' : 'Turn on for this device'}
        </Button>
        {on && <Button disabled={busy} onClick={test}>Send a test</Button>}
      </Stack>
      {message && <Alert severity={message.severity}>{message.text}</Alert>}
      {on && settings && !KINDS.some(([key]) => String((settings as Record<string, unknown>)[key]) === 'true') && (
        <Alert severity="info">Switch on what you want to be told about below. Nothing is sent until you do.</Alert>
      )}
      <Stack>
        {KINDS.map(([key, label]) => (
          <FormControlLabel
            key={key}
            label={label}
            control={(
              <Switch
                checked={String((settings as Record<string, unknown> | null)?.[key]) === 'true'}
                disabled={!settings}
                onChange={(e) => run(async () => {
                  await apiPost<object>('/api/settings', { key, value: String(e.target.checked) });
                  await refetch();
                })}
              />
            )}
          />
        ))}
      </Stack>
    </Stack>
  );
}
