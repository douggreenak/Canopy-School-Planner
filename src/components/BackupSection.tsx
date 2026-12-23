'use client';
import dynamic from 'next/dynamic';
import CircularProgress from '@mui/material/CircularProgress';
import BackupIcon from '@mui/icons-material/Backup';
import LazySection from '@/components/LazySection';

const BackupBody = dynamic(() => import('@/components/BackupBody'), { loading: () => <CircularProgress size={24} /> });

export default function BackupSection() {
  return (
    <LazySection id="settings-backup" icon={<BackupIcon color="primary" />} title="Backup & Restore">
      <BackupBody />
    </LazySection>
  );
}
