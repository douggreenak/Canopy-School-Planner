'use client';
import { useEffect, useState } from 'react';
import Alert from '@mui/material/Alert';
import Button from '@mui/material/Button';
import FormControl from '@mui/material/FormControl';
import InputLabel from '@mui/material/InputLabel';
import MenuItem from '@mui/material/MenuItem';
import Select from '@mui/material/Select';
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

const clock = (hour: number) => `${((hour + 11) % 12) + 1}:00 ${hour < 12 ? 'AM' : 'PM'}`;
const DUE_HOURS = [6, 7, 8, 12, 15, 16, 17, 18, 19, 20, 21];
const MORNING_HOURS = [5, 6, 7, 8, 9, 12, 15];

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

  const saved = (key: string, fallback: string) => String((settings as Record<string, unknown> | null)?.[key] ?? fallback);
  const save = (key: string, value: string) => run(async () => {
    await apiPost<object>('/api/settings', { key, value });
    await refetch();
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
        sync. Times are in your school&apos;s timezone and can be up to an hour late.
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
                onChange={(e) => save(key, String(e.target.checked))}
              />
            )}
          />
        ))}
      </Stack>
      <Stack direction="row" spacing={1.5} useFlexGap sx={{ flexWrap: 'wrap', width: '100%' }}>
        <FormControl size="small" sx={{ minWidth: 220 }}>
          <InputLabel id="due-hour">Send the due reminder at</InputLabel>
          <Select labelId="due-hour" label="Send the due reminder at" value={saved('notifyDueHour', '16')} disabled={!settings} onChange={(e) => save('notifyDueHour', e.target.value)}>
            {DUE_HOURS.map((h) => <MenuItem key={h} value={String(h)}>{clock(h)}{h < 12 ? ' (what is due that day)' : ''}</MenuItem>)}
          </Select>
        </FormControl>
        <FormControl size="small" sx={{ minWidth: 220 }}>
          <InputLabel id="grades-after">Grade alerts overnight</InputLabel>
          <Select labelId="grades-after" label="Grade alerts overnight" value={saved('notifyGradesAfter', '7')} disabled={!settings} onChange={(e) => save('notifyGradesAfter', e.target.value)}>
            <MenuItem value="any">Send right away</MenuItem>
            {MORNING_HOURS.map((h) => <MenuItem key={h} value={String(h)}>Hold until {clock(h)}</MenuItem>)}
          </Select>
        </FormControl>
      </Stack>
    </Stack>
  );
}
