'use client';
import { useEffect } from 'react';
import { onCacheChange, peekCache } from '@/lib/hooks';
import { buildOfflineSnapshot, OFFLINE_KEY, type OfflineData } from '@/lib/offlineSnapshot';

const SOURCES: Record<keyof OfflineData, string> = {
  classes: '/api/classes',
  disruptions: '/api/disruptions',
  homework: '/api/homework',
  tasks: '/api/tasks',
  settings: '/api/settings',
};

/**
 * While signed in, keeps a copy of the coming schedule and to-dos on this
 * device for the offline page. It only reads what pages have already loaded,
 * so it never causes a request of its own.
 */
export default function OfflineSupport() {
  useEffect(() => {
    if (process.env.NODE_ENV === 'production') {
      navigator.serviceWorker?.register('/sw.js').catch(() => {});
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const save = () => {
      const data = Object.fromEntries(Object.entries(SOURCES).map(([name, url]) => [name, peekCache(url)]));
      if (Object.values(data).some((v) => v === undefined || v === null)) return;
      try {
        localStorage.setItem(OFFLINE_KEY, JSON.stringify(buildOfflineSnapshot(data as unknown as OfflineData)));
      } catch {
        // Storage full or blocked: the offline page just has nothing newer to show.
      }
    };
    const schedule = () => { clearTimeout(timer); timer = setTimeout(save, 500); };
    schedule();
    const stop = onCacheChange(schedule);
    return () => { clearTimeout(timer); stop(); };
  }, []);
  return null;
}
