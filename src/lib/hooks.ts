'use client';
// ============================================================
// Client-side data fetching hooks
// ============================================================
import { useState, useEffect, useCallback, useRef, useSyncExternalStore } from 'react';
import type { KeyboardEvent } from 'react';
import type { SchoolClass, Homework, Exam, Task, ScheduleDisruption, GradeHistoryEntry, SyncLogEntry, AppSettings } from '@/types';

// Global state to deduplicate ongoing requests and provide a basic cache.
const ongoingRequests = new Map<string, Promise<unknown>>();
// `etag` is set only while `data` is exactly what the server sent with it.
type CacheEntry = { data: unknown; timestamp: number; etag?: string };
const globalCache = new Map<string, CacheEntry>();
const CACHE_TTL = 5_000; // 5 seconds

// Background refresh cadence — keeps every page's data current without a
// manual reload. Long enough that it never fights with the 5s optimistic
// "undo" windows some pages use (e.g. Tasks' delete-undo snackbar), short
// enough that changes made elsewhere (another tab, a scheduled sync) show up
// within about a minute.
const POLL_MS = 60_000;

// Subscription system so all instances of useFetch(url) see the same data.
const subscribers = new Map<string, Set<() => void>>();
// One interval per URL, ref-counted by subscriber count — only polls URLs
// something on screen is actually showing.
const pollers = new Map<string, ReturnType<typeof setInterval>>();

// Told about every change to the cache, without keeping anything polling.
const cacheListeners = new Set<() => void>();

export function onCacheChange(listener: () => void): () => void {
  cacheListeners.add(listener);
  return () => { cacheListeners.delete(listener); };
}

export function peekCache(url: string): unknown {
  return globalCache.get(url)?.data;
}

function notifySubscribers(url: string) {
  cacheListeners.forEach((listener) => listener());
  const subs = subscribers.get(url);
  if (subs) subs.forEach((cb) => cb());
}

function startPolling(url: string) {
  if (pollers.has(url)) return;
  const id = setInterval(() => {
    if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
    fetchWithDeduplication(url, true).catch(() => {
      // Poll failures are silent — last-good cached data stays on screen and
      // the next tick (or a focus/reconnect revalidation) will retry.
    });
  }, POLL_MS);
  pollers.set(url, id);
}

function stopPolling(url: string) {
  const id = pollers.get(url);
  if (id !== undefined) {
    clearInterval(id);
    pollers.delete(url);
  }
}

function subscribe(url: string, cb: () => void) {
  let subs = subscribers.get(url);
  if (!subs) { subs = new Set(); subscribers.set(url, subs); }
  subs.add(cb);
  if (subs.size === 1) startPolling(url);
  return () => {
    subs!.delete(cb);
    if (subs!.size === 0) {
      subscribers.delete(url);
      stopPolling(url);
    }
  };
}

// Revalidate every URL something is actually showing right now — used on tab
// focus and on network reconnect so data catches up immediately instead of
// waiting up to POLL_MS.
function revalidateAllSubscribed() {
  for (const url of subscribers.keys()) {
    fetchWithDeduplication(url, true).catch(() => {});
  }
}

let globalListenersInstalled = false;
function ensureGlobalListeners() {
  if (globalListenersInstalled || typeof window === 'undefined') return;
  globalListenersInstalled = true;
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') revalidateAllSubscribed();
  });
  window.addEventListener('online', revalidateAllSubscribed);
}

function getSnapshot<T>(url: string): T | null {
  return (globalCache.get(url)?.data as T | undefined) ?? null;
}

/**
 * Clear all client-side cached data and in-flight requests.
 * Call on logout so the next user can't see the previous user's data.
 */
export function clearClientCache() {
  globalCache.clear();
  ongoingRequests.clear();
}

/** Removes the copy kept for the offline page (see offlineSnapshot.ts). */
export function clearOfflineCopy() {
  localStorage.removeItem('canopy-offline');
}

/**
 * Debounces a callback — used by the Settings page's autosave text fields so
 * a fast typist doesn't fire one request per keystroke. Returns a stable
 * function reference; always calls the LATEST `fn` passed in (via a ref),
 * so callers don't need to worry about stale closures the way a plain
 * useCallback-wrapped debounce would.
 */
export function useDebouncedCallback<A extends unknown[]>(fn: (...args: A) => void, delayMs: number): (...args: A) => void {
  const fnRef = useRef(fn);
  // Assigning ref.current directly during render is unsafe (disallowed by
  // the react-hooks/refs lint rule) — commit the latest `fn` in an effect
  // instead. Safe here because the returned callback is only ever invoked
  // later from a real event (a keystroke), well after effects have flushed.
  useEffect(() => { fnRef.current = fn; });
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  return useCallback((...args: A) => {
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => fnRef.current(...args), delayMs);
  }, [delayMs]);
}

/**
 * Wire onto a Dialog's `onKeyDown` so Enter confirms and closes it — the
 * same action its primary button would take — instead of doing nothing.
 * Returns a no-op handler while `enabled` is false (e.g. the dialog isn't
 * open, or its primary action is currently disabled), so spreading it
 * unconditionally is safe.
 *
 * Deliberately skips:
 *  - Shift+Enter (so multiline TextFields can still insert a newline)
 *  - plain Enter inside a <textarea> (same reason — no modifier needed there)
 *  - any keydown a descendant already called preventDefault() on — MUI's
 *    Select/Autocomplete/DatePicker all preventDefault() on the Enter that
 *    opens or commits their own popup, and since a real DOM event still only
 *    reaches this handler in the bubble phase *after* those run, checking
 *    `defaultPrevented` reliably means "a popup already used this Enter".
 */
export function useEnterConfirm(enabled: boolean, onConfirm: () => void): (e: KeyboardEvent) => void {
  return (e: KeyboardEvent) => {
    if (!enabled) return;
    if (e.key !== 'Enter' || e.shiftKey || e.defaultPrevented) return;
    const target = e.target as HTMLElement;
    if (target.tagName === 'TEXTAREA' || target.closest('[contenteditable="true"]')) return;
    e.preventDefault();
    onConfirm();
  };
}

export type AutosaveStatus = 'idle' | 'saving' | 'saved' | 'error';

/**
 * Tracks a brief "Saving… / Saved" state for one autosaving Settings
 * section — call markSaving() right before the request, then markSaved()/
 * markError() when it settles. "Saved" reverts to idle on its own after a
 * couple seconds; "saving"/"error" don't auto-clear (an error should stay
 * visible until the next attempt).
 */
export function useAutosaveStatus() {
  const [status, setStatus] = useState<AutosaveStatus>('idle');
  const clearTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const markSaving = useCallback(() => {
    if (clearTimerRef.current) clearTimeout(clearTimerRef.current);
    setStatus('saving');
  }, []);
  const markSaved = useCallback(() => {
    setStatus('saved');
    if (clearTimerRef.current) clearTimeout(clearTimerRef.current);
    clearTimerRef.current = setTimeout(() => setStatus('idle'), 2000);
  }, []);
  const markError = useCallback(() => {
    if (clearTimerRef.current) clearTimeout(clearTimerRef.current);
    setStatus('error');
  }, []);

  useEffect(() => () => { if (clearTimerRef.current) clearTimeout(clearTimerRef.current); }, []);

  return { status, markSaving, markSaved, markError };
}

/**
 * iOS Safari fix: opening the on-screen keyboard shrinks the VISUAL
 * viewport but leaves the LAYOUT viewport (and the page's scroll position)
 * alone, so a focused text field near the bottom of the screen ends up
 * hidden behind the keyboard instead of the page auto-scrolling to keep it
 * visible, the way it does on most other mobile browsers. The user has to
 * scroll manually (or type blind) to see what they're typing.
 *
 * Tracks the currently-focused text input/textarea/contenteditable and
 * re-scrolls it into view whenever the visual viewport's size settles after
 * changing (the keyboard opening, closing, or being resized by e.g. a
 * predictive-text bar) — a no-op everywhere the VisualViewport API isn't
 * supported (desktop browsers, which have no on-screen keyboard to react to
 * anyway). Call once, near the app's root.
 */
export function useIOSKeyboardScrollFix() {
  useEffect(() => {
    if (typeof window === 'undefined' || !window.visualViewport) return;
    const vv = window.visualViewport;

    let focusedEl: HTMLElement | null = null;
    const isTextInput = (el: EventTarget | null): el is HTMLElement =>
      !!el && el instanceof HTMLElement &&
      (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable);

    const onFocusIn = (e: FocusEvent) => {
      if (isTextInput(e.target)) focusedEl = e.target;
    };
    const onFocusOut = () => { focusedEl = null; };

    // Debounced: visualViewport fires several resize events while the
    // keyboard's show/hide animation is still in progress — scrolling mid-
    // animation gets fought by iOS and can leave the field exactly where it
    // started. Waiting for the events to stop means scrolling only once the
    // viewport has actually settled at its new height.
    let settleTimer: ReturnType<typeof setTimeout> | null = null;
    const onViewportChange = () => {
      if (!focusedEl) return;
      if (settleTimer) clearTimeout(settleTimer);
      settleTimer = setTimeout(() => {
        focusedEl?.scrollIntoView({ block: 'center', behavior: 'smooth' });
      }, 100);
    };

    document.addEventListener('focusin', onFocusIn);
    document.addEventListener('focusout', onFocusOut);
    vv.addEventListener('resize', onViewportChange);

    return () => {
      document.removeEventListener('focusin', onFocusIn);
      document.removeEventListener('focusout', onFocusOut);
      vv.removeEventListener('resize', onViewportChange);
      if (settleTimer) clearTimeout(settleTimer);
    };
  }, []);
}

async function fetchWithDeduplication<T>(url: string, forceRefresh = false): Promise<T> {
  if (!forceRefresh) {
    const cached = globalCache.get(url);
    if (cached && Date.now() - cached.timestamp < CACHE_TTL) {
      return cached.data as T;
    }
  }

  if (ongoingRequests.has(url)) {
    return ongoingRequests.get(url) as Promise<T>;
  }

  const known = globalCache.get(url);
  const requestPromise = fetch(url, known?.etag ? { headers: { 'If-None-Match': known.etag } } : undefined)
    .then(async (r) => {
      if (r.status === 304 && known) {
        const current = globalCache.get(url);
        // Cleared by a sign-out while this was in flight: don't put it back.
        if (current) {
          globalCache.set(url, { ...known, timestamp: Date.now() });
          // Only a local edit made meanwhile gives subscribers something new.
          if (current.data !== known.data) notifySubscribers(url);
        }
        return known.data as T;
      }
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const d = await r.json();
      globalCache.set(url, { data: d, timestamp: Date.now(), etag: r.headers.get('etag') ?? undefined });
      notifySubscribers(url);
      return d as T;
    })
    .finally(() => {
      ongoingRequests.delete(url);
    });

  ongoingRequests.set(url, requestPromise);
  return requestPromise;
}

/**
 * Fill the cache for the dashboard's data with one request, started alongside
 * the sign-in check. Hooks that mount meanwhile wait on it instead of fetching.
 * If it fails, each URL is fetched the usual way.
 */
export function prefetchAppData() {
  const urls = ['/api/classes', '/api/homework', '/api/exams', '/api/tasks', '/api/disruptions', '/api/settings']
    .filter((url) => !ongoingRequests.has(url));
  if (urls.length === 0) return;
  const bundle = fetch('/api/bootstrap').then((r) => {
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.json() as Promise<Record<string, { data: unknown; etag: string }>>;
  });
  for (const url of urls) {
    const request: Promise<unknown> = bundle.then(
      ({ [url]: { data, etag } }) => {
        // Not ours any more after a sign-out cleared the cache.
        if (ongoingRequests.get(url) === request) {
          globalCache.set(url, { data, etag, timestamp: Date.now() });
          notifySubscribers(url);
        }
        return data;
      },
      () => {
        ongoingRequests.delete(url);
        return fetchWithDeduplication(url, true);
      },
    );
    ongoingRequests.set(url, request);
    request
      .finally(() => { if (ongoingRequests.get(url) === request) ongoingRequests.delete(url); })
      .catch(() => {}); // whoever is waiting on it handles the error
  }
}

export function useFetch<T>(url: string) {
  ensureGlobalListeners();

  const cached = useSyncExternalStore(
    (cb) => subscribe(url, cb),
    () => getSnapshot<T>(url),
    () => null,
  );

  const [data, setData] = useState<T | null>(cached);
  // `loading` — true only until the FIRST data arrives for this URL, so a
  // page can show a skeleton in place of content that's never been fetched
  // yet. `validating` — true whenever ANY fetch for this URL is in flight,
  // including background polls/refetches after data already exists — for a
  // subtle in-place indicator that never discards what's already rendered.
  const [loading, setLoading] = useState(cached === null);
  const [validating, setValidating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (cached === null) return;
    setData(cached);
    setLoading(false); // a later poll can succeed after the first load failed
  }, [cached]);

  // Calling this means "something changed, ask the server" — a cached copy
  // would hide the change just made. Only the first load on mount may reuse one.
  const refetch = useCallback(async (forceRefresh = true): Promise<T> => {
    setValidating(true);
    setError(null);
    try {
      // A request already in flight may predate the change, so let it finish first.
      if (forceRefresh) await ongoingRequests.get(url)?.catch(() => {});
      const d = await fetchWithDeduplication<T>(url, forceRefresh);
      setData(d);
      setLoading(false);
      return d;
    } catch (e) {
      const errorMessage = e instanceof Error ? e.message : String(e);
      setError(errorMessage);
      throw e;
    } finally {
      setValidating(false);
    }
  }, [url]);

  // The failure is already in `error`; the poll retries.
  useEffect(() => { if (cached === null) refetch(false).catch(() => {}); }, [refetch, cached]);

  const mutate = useCallback((next: T | null | ((prev: T | null) => T | null)) => {
    setData((prev) => {
      const updated = typeof next === 'function' ? (next as (p: T | null) => T | null)(prev) : next;
      globalCache.set(url, { data: updated, timestamp: Date.now() });
      // Defer to a microtask: notifySubscribers synchronously fires every other
      // useFetch(url) instance's setState (via useSyncExternalStore), and doing
      // that from inside this component's own setState updater — while React is
      // still processing this update — trips "Cannot update a component while
      // rendering a different component". A page that mounts several of these
      // hooks (e.g. Tasks: homework + tasks + classes + settings) and calls
      // mutate() from an event handler hits this every time; deferring one tick
      // lets this update finish first without changing anything mutate() callers
      // observe (they only ever await the follow-up API call, never read the
      // cache synchronously).
      queueMicrotask(() => notifySubscribers(url));
      return updated;
    });
  }, [url]);

  return { data, loading, validating, error, refetch, mutate };
}

export function useClasses() {
  return useFetch<SchoolClass[]>('/api/classes');
}

export function useHomework() {
  return useFetch<Homework[]>('/api/homework');
}

export function useExams() {
  return useFetch<Exam[]>('/api/exams');
}

export function useTasks() {
  return useFetch<Task[]>('/api/tasks');
}

export function useDisruptions() {
  return useFetch<ScheduleDisruption[]>('/api/disruptions');
}

export function useGradeHistory(classId?: string) {
  const url = classId ? `/api/grade-history?classId=${encodeURIComponent(classId)}` : '/api/grade-history';
  return useFetch<GradeHistoryEntry[]>(url);
}

export interface ArchivedClassRow {
  id: string; name: string; teacher: string; period: number;
  grade?: string; gradePercent?: number; isAp: boolean; schoolYear: string; archivedAt: string;
}
export function useArchivedClasses() {
  return useFetch<ArchivedClassRow[]>('/api/archive');
}

export function useSyncLog(classId?: string, limit = 200) {
  const url = classId
    ? `/api/sync-log?classId=${encodeURIComponent(classId)}&limit=${limit}`
    : `/api/sync-log?limit=${limit}`;
  return useFetch<SyncLogEntry[]>(url);
}

/** Saved pretend grades for every class: { classId: { assignmentKey: percent } }. */
export function useGradeSandboxes() {
  return useFetch<Record<string, Record<string, number>>>('/api/grade-sandbox');
}

export function useSettings() {
  return useFetch<Partial<AppSettings>>('/api/settings');
}

/**
 * Read-through GET for use outside a hook (e.g. a component that needs a
 * one-off value on mount rather than a live-updating subscription). Shares
 * the same cache + in-flight request dedup as useFetch/useSettings/etc., so
 * a raw fetch('/api/settings') that used to fire independently — and
 * duplicate whatever useSettings() elsewhere on the page just requested —
 * now collapses into that same request when one is already in flight, or
 * returns the still-fresh cached value.
 */
export async function apiGet<T>(url: string, forceRefresh = false): Promise<T> {
  return fetchWithDeduplication<T>(url, forceRefresh);
}

// Mutation helpers
export async function apiPost<T>(url: string, body: T) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

export async function apiPut<T>(url: string, body: T) {
  const res = await fetch(url, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

export async function apiPatch<T>(url: string, body: T) {
  const res = await fetch(url, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

export async function apiDelete(url: string) {
  const res = await fetch(url, { method: 'DELETE' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}
