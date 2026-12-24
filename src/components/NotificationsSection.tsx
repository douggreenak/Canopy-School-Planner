'use client';
import NotificationsIcon from '@mui/icons-material/Notifications';
import dynamic from 'next/dynamic';
import LazySection from '@/components/LazySection';

const NotificationsBody = dynamic(() => import('@/components/NotificationsBody'), { ssr: false });

export default function NotificationsSection() {
  return (
    <LazySection id="settings-notifications" icon={<NotificationsIcon color="primary" />} title="Notifications">
      <NotificationsBody />
    </LazySection>
  );
}
