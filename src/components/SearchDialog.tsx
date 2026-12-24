'use client';
import { useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import Chip from '@mui/material/Chip';
import Dialog from '@mui/material/Dialog';
import DialogContent from '@mui/material/DialogContent';
import List from '@mui/material/List';
import ListItemButton from '@mui/material/ListItemButton';
import ListItemText from '@mui/material/ListItemText';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { useClasses, useHomework, useTasks, useExams } from '@/lib/hooks';
import { searchItems, type SearchResult } from '@/lib/search';

/** One box to find any class, assignment, task or exam. Mounted only while open. */
export default function SearchDialog({ onClose }: { onClose: () => void }) {
  const router = useRouter();
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState(0);
  const { data: classes, loading: a } = useClasses();
  const { data: homework, loading: b } = useHomework();
  const { data: tasks, loading: c } = useTasks();
  const { data: exams, loading: d } = useExams();
  const loading = a || b || c || d;
  const results = useMemo(
    () => searchItems(query, { classes: classes ?? [], homework: homework ?? [], tasks: tasks ?? [], exams: exams ?? [] }),
    [query, classes, homework, tasks, exams],
  );

  const open = (r: SearchResult) => {
    onClose();
    // A full load when only the query differs, so the page reads it again.
    if (r.href.startsWith(`${window.location.pathname}?`)) window.location.assign(r.href);
    else router.push(r.href);
  };

  return (
    <Dialog open onClose={onClose} fullWidth maxWidth="sm" sx={{ '& .MuiDialog-container': { alignItems: 'flex-start' } }}>
      <DialogContent sx={{ p: 1.5 }}>
        <TextField
          autoFocus
          fullWidth
          placeholder="Search classes, assignments, tasks and exams"
          value={query}
          onChange={(e) => { setQuery(e.target.value); setSelected(0); }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') { e.preventDefault(); setSelected((i) => Math.min(i + 1, results.length - 1)); }
            if (e.key === 'ArrowUp') { e.preventDefault(); setSelected((i) => Math.max(i - 1, 0)); }
            if (e.key === 'Enter' && results[selected]) { e.preventDefault(); open(results[selected]); }
          }}
          slotProps={{ htmlInput: { 'aria-label': 'Search' } }}
        />
        {query.trim() && results.length === 0 && (
          <Typography variant="body2" color="text.secondary" sx={{ p: 1.5 }}>{loading ? 'Loading…' : 'Nothing found.'}</Typography>
        )}
        <List dense sx={{ maxHeight: '60vh', overflow: 'auto' }}>
          {results.map((r, i) => (
            <ListItemButton key={`${r.kind}-${r.id}`} selected={i === selected} onClick={() => open(r)}>
              <ListItemText primary={r.title} secondary={r.detail} slotProps={{ primary: { sx: { opacity: r.done ? 0.6 : 1 } } }} />
              <Chip size="small" variant="outlined" label={r.kind} sx={{ ml: 1 }} />
            </ListItemButton>
          ))}
        </List>
      </DialogContent>
    </Dialog>
  );
}
