'use client';
// ============================================================
// Grade Sandbox state for one class: pretend ("what if I'd scored…") grades
// layered over the real ones. Off by default and always starts from the real
// grades; pretend scores autosave to the server so they survive a reload and
// can be loaded again later. Turning it off just stops applying them.
// ============================================================
import { useCallback, useEffect, useRef, useState } from 'react';
import { useGradeSandboxes } from '@/lib/hooks';

export type SandboxSaveState = 'idle' | 'saving' | 'saved' | 'error';

const SAVE_DELAY_MS = 600;

async function putOverrides(classId: string, overrides: Record<string, number>): Promise<boolean> {
  try {
    const res = await fetch('/api/grade-sandbox', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ classId, overrides }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export function useGradeSandbox(classId: string) {
  const { data: allSaved, loading, mutate } = useGradeSandboxes();
  const [on, setOn] = useState(false);
  const [overrides, setOverrides] = useState<Record<string, number>>({});
  const [saveState, setSaveState] = useState<SandboxSaveState>('idle');
  const [asking, setAsking] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latest = useRef(overrides);
  useEffect(() => { latest.current = overrides; });

  const saved = allSaved?.[classId];
  const hasSaved = !!saved && Object.keys(saved).length > 0;

  // (A different class is a different page instance — Next keys dynamic segments — so state starts fresh: off, real grades.)

  const flush = useCallback(async () => {
    if (timer.current) { clearTimeout(timer.current); timer.current = null; }
    setSaveState('saving');
    const ok = await putOverrides(classId, latest.current);
    setSaveState(ok ? 'saved' : 'error');
    if (ok) mutate((prev) => {
      const next = { ...(prev ?? {}) };
      if (Object.keys(latest.current).length > 0) next[classId] = latest.current; else delete next[classId];
      return next;
    });
  }, [classId, mutate]);

  // Don't lose a pending edit when leaving the page.
  useEffect(() => () => {
    if (timer.current) {
      clearTimeout(timer.current);
      void putOverrides(classId, latest.current);
    }
  }, [classId]);

  const scheduleSave = useCallback(() => {
    setSaveState('saving');
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => { void flush(); }, SAVE_DELAY_MS);
  }, [flush]);

  /** User flipped the switch on: ask about previous pretend grades if there are any, otherwise just start (from the real grades). */
  const requestOn = useCallback(() => {
    if (hasSaved) setAsking(true);
    else { setOverrides({}); setOn(true); }
  }, [hasSaved]);

  /** Answer to the "load previous?" question. Default / safe answer is the real grades. */
  const start = useCallback(async (loadPrevious: boolean) => {
    setAsking(false);
    if (loadPrevious && saved) {
      setOverrides({ ...saved });
    } else {
      setOverrides({});
      if (hasSaved) { latest.current = {}; await flush(); } // starting from real grades replaces the old pretend ones
    }
    setOn(true);
  }, [saved, hasSaved, flush]);

  const turnOff = useCallback(() => {
    if (timer.current) void flush(); // persist anything still pending first
    setOn(false);
  }, [flush]);

  /** Set (or with null, clear) one assignment's pretend percent. */
  const setScore = useCallback((key: string, percent: number | null) => {
    setOverrides((prev) => {
      const next = { ...prev };
      if (percent === null || !Number.isFinite(percent)) delete next[key]; else next[key] = Math.min(200, Math.max(0, percent));
      latest.current = next;
      return next;
    });
    scheduleSave();
  }, [scheduleSave]);

  const reset = useCallback(async () => {
    setOverrides({});
    latest.current = {};
    await flush();
  }, [flush]);

  return {
    on, overrides, saveState, asking, hasSaved, loading,
    requestOn, start, cancelAsk: () => setAsking(false), turnOff, setScore, reset,
  };
}
