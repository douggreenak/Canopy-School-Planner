'use client';
import dynamic from 'next/dynamic';
import CircularProgress from '@mui/material/CircularProgress';
import ApiIcon from '@mui/icons-material/Api';
import LazySection from '@/components/LazySection';

const ApiAccessBody = dynamic(() => import('@/components/ApiAccessBody'), { loading: () => <CircularProgress size={24} /> });

export default function ApiAccessSection() {
  return (
    <LazySection id="settings-api" icon={<ApiIcon color="primary" />} title="API & MCP access">
      <ApiAccessBody />
    </LazySection>
  );
}
