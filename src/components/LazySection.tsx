'use client';
import { useState, type ReactNode } from 'react';
import Accordion from '@mui/material/Accordion';
import AccordionSummary from '@mui/material/AccordionSummary';
import AccordionDetails from '@mui/material/AccordionDetails';
import Typography from '@mui/material/Typography';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';

/**
 * A collapsed Settings section whose contents are only mounted once it has been
 * opened (and stay mounted after, so closing it loses nothing).
 */
export default function LazySection({ id, icon, title, children }: { id: string; icon: ReactNode; title: ReactNode; children: ReactNode }) {
  const [opened, setOpened] = useState(false);
  return (
    <Accordion id={id} disableGutters onChange={(_, open) => { if (open) setOpened(true); }} sx={{ '&:before': { display: 'none' } }}>
      <AccordionSummary expandIcon={<ExpandMoreIcon />}>
        <Typography variant="h6" sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
          {icon} {title}
        </Typography>
      </AccordionSummary>
      <AccordionDetails>{opened && children}</AccordionDetails>
    </Accordion>
  );
}
