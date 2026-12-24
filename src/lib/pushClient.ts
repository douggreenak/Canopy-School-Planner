// Turning notifications on and off for this browser.
const OWNER_KEY = 'canopy-push-user'; // who turned them on here

export const pushSupported = () => typeof window !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

async function subscription(): Promise<PushSubscription | null> {
  const registration = await navigator.serviceWorker.getRegistration();
  return (await registration?.pushManager.getSubscription()) ?? null;
}

export async function pushEnabled(userId: string): Promise<boolean> {
  return pushSupported() && localStorage.getItem(OWNER_KEY) === userId && !!(await subscription());
}

const send = (method: 'POST' | 'DELETE', body: unknown) =>
  fetch('/api/notifications', { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

/** Subscribes this browser and tells the server. Throws with a message to show. */
export async function enablePush(userId: string): Promise<void> {
  if ((await Notification.requestPermission()) !== 'granted') {
    throw new Error('Notifications are blocked for Canopy. Allow them in your browser settings and try again.');
  }
  await navigator.serviceWorker.register('/sw.js');
  const registration = await navigator.serviceWorker.ready;
  const res = await fetch('/api/notifications');
  if (!res.ok) throw new Error('Could not turn notifications on. Please try again.');
  const { publicKey } = await res.json();
  const sub = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: publicKey });
  if (!(await send('POST', { subscription: sub.toJSON() })).ok) throw new Error('Could not turn notifications on. Please try again.');
  localStorage.setItem(OWNER_KEY, userId);
}

export async function disablePush(): Promise<void> {
  localStorage.removeItem(OWNER_KEY);
  const sub = await subscription();
  if (!sub) return;
  await send('DELETE', { endpoint: sub.endpoint }).catch(() => {});
  await sub.unsubscribe();
}

/** Signed out: stop this browser receiving, but remember whose it was. */
export async function pausePush(): Promise<void> {
  if (pushSupported()) await (await subscription())?.unsubscribe();
}

/** Signed in again: switch back on if this same person had it on here. */
export async function resumePush(userId: string): Promise<void> {
  if (!pushSupported() || localStorage.getItem(OWNER_KEY) !== userId || Notification.permission !== 'granted') return;
  if (!(await subscription())) await enablePush(userId);
}
